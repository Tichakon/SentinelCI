import type { FastifyInstance } from 'fastify';
import { and, asc, count, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { projectMembers, projects, users, type Database } from '@scanner/db';
import { denyRole, dropUnusableBindings, getProjectAccess, type DbOrTx } from '../services/project-access.js';
import { authenticate } from './auth.js';

const roleSchema = z.enum(['owner', 'editor', 'viewer']);
const projectParams = z.object({ id: z.string().uuid() });
const memberParams = projectParams.extend({ userId: z.string().uuid() });
const addSchema = z.object({ email: z.string().trim().email().max(255), role: roleSchema });
const changeSchema = z.object({ role: roleSchema });

const NOT_FOUND = 'Project not found';

/** Serializes membership changes of one project, so two owners cannot remove each other at once. */
async function lockProject(tx: DbOrTx, id: string) {
  const [project] = await tx
    .select({ id: projects.id, createdBy: projects.createdBy })
    .from(projects)
    .where(eq(projects.id, id))
    .for('update');
  return project;
}

async function isLastOwner(tx: DbOrTx, projectId: string, role: string) {
  if (role !== 'owner') {
    return false;
  }
  const [row] = await tx
    .select({ total: count() })
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.role, 'owner')));
  return Number(row?.total ?? 0) <= 1;
}

const LAST_OWNER = { code: 409, body: { error: 'A project needs at least one owner' } };

export async function registerProjectMemberRoutes(app: FastifyInstance, db: Database): Promise<void> {
  app.get('/api/projects/:id/members', { preHandler: authenticate }, async (request, reply) => {
    const params = projectParams.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'Invalid project ID' });
    }
    const [project] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, params.data.id))
      .limit(1);
    const access = project ? await getProjectAccess(db, project.id, request.user) : null;
    const denied = denyRole(access?.role, 'viewer', NOT_FOUND);
    if (denied) {
      return reply.code(denied.code).send(denied.body);
    }
    const members = await db
      .select({
        userId: users.id,
        email: users.email,
        role: projectMembers.role,
        createdAt: projectMembers.createdAt,
      })
      .from(projectMembers)
      .innerJoin(users, eq(users.id, projectMembers.userId))
      .where(eq(projectMembers.projectId, params.data.id))
      .orderBy(asc(projectMembers.createdAt), asc(users.email));
    return reply.send({ members });
  });

  app.post('/api/projects/:id/members', { preHandler: authenticate }, async (request, reply) => {
    const params = projectParams.safeParse(request.params);
    const parsed = addSchema.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.code(400).send({ error: 'Invalid input' });
    }
    const outcome = await db.transaction(async (tx) => {
      const project = await lockProject(tx, params.data.id);
      const access = project ? await getProjectAccess(tx, project.id, request.user) : null;
      const denied = denyRole(access?.role, 'owner', NOT_FOUND);
      if (denied) {
        return denied;
      }
      const [user] = await tx
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(sql`lower(${users.email}) = ${parsed.data.email.toLowerCase()}`)
        .limit(1);
      if (!user) {
        return { code: 404, body: { error: 'No account uses this email' } };
      }
      const [added] = await tx
        .insert(projectMembers)
        .values({ projectId: params.data.id, userId: user.id, role: parsed.data.role })
        .onConflictDoNothing()
        .returning();
      if (!added) {
        return { code: 409, body: { error: 'This user is already a member' } };
      }
      return {
        code: 201,
        body: {
          member: { userId: user.id, email: user.email, role: added.role, createdAt: added.createdAt },
        },
      };
    });
    return reply.code(outcome.code).send(outcome.body);
  });

  app.patch(
    '/api/projects/:id/members/:userId',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = memberParams.safeParse(request.params);
      const parsed = changeSchema.safeParse(request.body);
      if (!params.success || !parsed.success) {
        return reply.code(400).send({ error: 'Invalid input' });
      }
      const { id, userId } = params.data;
      const { role } = parsed.data;
      const outcome = await db.transaction(async (tx) => {
        const project = await lockProject(tx, id);
        const access = project ? await getProjectAccess(tx, id, request.user) : null;
        const denied = denyRole(access?.role, 'owner', NOT_FOUND);
        if (denied) {
          return denied;
        }
        const where = and(eq(projectMembers.projectId, id), eq(projectMembers.userId, userId));
        const [member] = await tx.select().from(projectMembers).where(where);
        if (!member) {
          return { code: 404, body: { error: 'Member not found' } };
        }
        if (role !== 'owner' && (await isLastOwner(tx, id, member.role))) {
          return LAST_OWNER;
        }
        await tx.update(projectMembers).set({ role }).where(where);
        if (role !== 'owner' && project!.createdBy === userId) {
          await tx.update(projects).set({ createdBy: null }).where(eq(projects.id, id));
        }
        if (role === 'viewer') {
          await dropUnusableBindings(tx, [userId], { projectId: id });
        }
        return { code: 200, body: { member: { userId, role } } };
      });
      return reply.code(outcome.code).send(outcome.body);
    },
  );

  // Owners remove anyone; every member may leave
  app.delete(
    '/api/projects/:id/members/:userId',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = memberParams.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid input' });
      }
      const { id, userId } = params.data;
      const outcome = await db.transaction(async (tx) => {
        const project = await lockProject(tx, id);
        const access = project ? await getProjectAccess(tx, id, request.user) : null;
        const needed = userId === request.user.id ? 'viewer' : 'owner';
        const denied = denyRole(access?.role, needed, NOT_FOUND);
        if (denied) {
          return denied;
        }
        const where = and(eq(projectMembers.projectId, id), eq(projectMembers.userId, userId));
        const [member] = await tx.select().from(projectMembers).where(where);
        if (!member) {
          return { code: 404, body: { error: 'Member not found' } };
        }
        if (await isLastOwner(tx, id, member.role)) {
          return LAST_OWNER;
        }
        await tx.delete(projectMembers).where(where);
        if (project!.createdBy === userId) {
          await tx.update(projects).set({ createdBy: null }).where(eq(projects.id, id));
        }
        await dropUnusableBindings(tx, [userId], { projectId: id });
        return { code: 204, body: undefined };
      });
      return reply.code(outcome.code).send(outcome.body);
    },
  );
}
