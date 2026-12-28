import type { FastifyInstance } from 'fastify';
import { asc, count, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { projectMembers, users, type Database } from '@scanner/db';
import { dropUnusableBindings } from '../services/project-access.js';
import {
  createUser,
  hashPassword,
  lockUserChanges,
  newAccountSchema,
  newPasswordSchema,
  requireAdmin,
} from './auth.js';

const idParamSchema = z.object({ id: z.string().uuid() });

export async function registerUserRoutes(app: FastifyInstance, db: Database): Promise<void> {
  app.get('/api/users', { preHandler: requireAdmin }, async (_request, reply) => {
    const [rows, projectCounts] = await Promise.all([
      db
        .select({
          id: users.id,
          email: users.email,
          role: users.role,
          createdAt: users.createdAt,
        })
        .from(users)
        .orderBy(asc(users.createdAt)),
      db
        .select({
          userId: projectMembers.userId,
          total: count(),
          sole: sql<number>`count(*) filter (where not exists (
            select 1 from project_members other
            where other.project_id = project_members.project_id
              and other.role = 'owner'
              and other.user_id <> project_members.user_id
          ))`,
        })
        .from(projectMembers)
        .where(eq(projectMembers.role, 'owner'))
        .groupBy(projectMembers.userId),
    ]);
    const countByUser = new Map(projectCounts.map((p) => [p.userId, p]));
    return reply.send({
      users: rows.map((u) => ({
        id: u.id,
        email: u.email,
        role: u.role,
        createdAt: u.createdAt,
        projectCount: Number(countByUser.get(u.id)?.total ?? 0),
        // Would be left without an owner if this account were deleted
        soleOwnerCount: Number(countByUser.get(u.id)?.sole ?? 0),
      })),
    });
  });

  app.post('/api/users', { preHandler: requireAdmin }, async (request, reply) => {
    const parsed = newAccountSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid input', details: parsed.error.flatten() });
    }
    const passwordHash = await hashPassword(parsed.data.password);
    const created = await db.transaction(async (tx) => {
      await lockUserChanges(tx);
      return createUser(tx, { email: parsed.data.email, passwordHash, role: 'member' });
    });
    if (!created) {
      return reply.code(409).send({ error: 'Email already registered' });
    }
    return reply.code(201).send({ user: created });
  });

  // Existing sessions end by themselves: every token carries the version of the password it was
  // issued for. The new password is never logged or returned.
  app.post('/api/users/:id/reset-password', { preHandler: requireAdmin }, async (request, reply) => {
    const params = idParamSchema.safeParse(request.params);
    const parsed = newPasswordSchema.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.code(400).send({ error: 'Invalid input' });
    }
    if (params.data.id === request.user.id) {
      return reply.code(400).send({ error: 'Use change password for your own account' });
    }
    const passwordHash = await hashPassword(parsed.data.password);
    const [updated] = await db
      .update(users)
      .set({ passwordHash })
      .where(eq(users.id, params.data.id))
      .returning({ id: users.id });
    if (!updated) {
      return reply.code(404).send({ error: 'User not found' });
    }
    request.log.info({ adminId: request.user.id, userId: updated.id }, 'Password reset by an admin');
    return reply.code(204).send();
  });

  // Deleting a user removes their memberships and groups. Projects stay for the other members (an
  // admin can appoint an owner if none is left). Scans and credentials stay with
  // created_by = NULL: only admins can see them and the worker injects them into no scan.
  app.delete('/api/users/:id', { preHandler: requireAdmin }, async (request, reply) => {
    const params = idParamSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'Invalid user ID' });
    }
    if (params.data.id === request.user.id) {
      return reply.code(400).send({ error: 'You cannot delete your own account' });
    }

    const outcome = await db.transaction(async (tx) => {
      await lockUserChanges(tx);
      const [target] = await tx
        .select({ id: users.id, role: users.role })
        .from(users)
        .where(eq(users.id, params.data.id))
        .limit(1);
      if (!target) {
        return 'missing' as const;
      }
      if (target.role === 'admin') {
        const [{ total }] = await tx
          .select({ total: count() })
          .from(users)
          .where(eq(users.role, 'admin'));
        if (Number(total) <= 1) {
          return 'last-admin' as const;
        }
      }
      const memberships = await tx
        .delete(projectMembers)
        .where(eq(projectMembers.userId, target.id))
        .returning({ projectId: projectMembers.projectId });
      for (const { projectId } of memberships) {
        await dropUnusableBindings(tx, [target.id], { projectId });
      }
      await tx.delete(users).where(eq(users.id, target.id));
      return 'deleted' as const;
    });

    if (outcome === 'missing') {
      return reply.code(404).send({ error: 'User not found' });
    }
    if (outcome === 'last-admin') {
      return reply.code(409).send({ error: 'Cannot delete the last admin account' });
    }
    return reply.code(204).send();
  });
}
