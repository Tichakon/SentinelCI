import type { FastifyInstance } from 'fastify';
import { asc, count, eq } from 'drizzle-orm';
import { z } from 'zod';
import { projects, users, type Database } from '@scanner/db';
import {
  createUser,
  hashPassword,
  lockUserChanges,
  newAccountSchema,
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
        .select({ createdBy: projects.createdBy, total: count() })
        .from(projects)
        .groupBy(projects.createdBy),
    ]);
    const countByUser = new Map(projectCounts.map((p) => [p.createdBy, Number(p.total)]));
    return reply.send({
      users: rows.map((u) => ({
        id: u.id,
        email: u.email,
        role: u.role,
        createdAt: u.createdAt,
        projectCount: countByUser.get(u.id) ?? 0,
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

  // Deleting a user cascades to their projects and groups. Scans and credentials stay with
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
