import type { FastifyInstance } from 'fastify';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { projectGroups, projectMembers, projects, type Database } from '@scanner/db';
import { authenticate, isAdmin } from './auth.js';

const idParamSchema = z.object({
  id: z.string().uuid(),
});

export const ALLOWED_GROUP_COLORS = [
  'cyan',
  'emerald',
  'violet',
  'amber',
  'rose',
  'sky',
  'slate',
] as const;

const createGroupSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300).optional().nullable(),
  color: z.enum(ALLOWED_GROUP_COLORS).optional().default('cyan'),
});

const updateGroupSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().trim().max(300).optional().nullable(),
  color: z.enum(ALLOWED_GROUP_COLORS).optional(),
});

export async function registerProjectGroupRoutes(
  app: FastifyInstance,
  db: Database,
): Promise<void> {
  app.get(
    '/api/project-groups',
    { preHandler: authenticate },
    async (request, reply) => {
      // An admin's list also contains projects they are not a member of; those are ungrouped
      const [groups, userProjects] = await Promise.all([
        db
          .select()
          .from(projectGroups)
          .where(eq(projectGroups.createdBy, request.user.id))
          .orderBy(asc(projectGroups.name)),
        db
          .select({ id: projects.id, groupId: projectMembers.groupId })
          .from(projects)
          .leftJoin(
            projectMembers,
            and(
              eq(projectMembers.projectId, projects.id),
              eq(projectMembers.userId, request.user.id),
            ),
          )
          .where(isAdmin(request.user) ? undefined : eq(projectMembers.userId, request.user.id)),
      ]);

      const countByGroupId = new Map<string, number>();
      let ungroupedCount = 0;
      for (const p of userProjects) {
        if (!p.groupId) {
          ungroupedCount += 1;
        } else {
          countByGroupId.set(p.groupId, (countByGroupId.get(p.groupId) ?? 0) + 1);
        }
      }

      return reply.send({
        groups: groups.map((g) => ({
          ...g,
          projectCount: countByGroupId.get(g.id) ?? 0,
        })),
        ungroupedCount,
      });
    },
  );

  app.post(
    '/api/project-groups',
    { preHandler: authenticate },
    async (request, reply) => {
      const parsed = createGroupSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: 'Invalid input', details: parsed.error.flatten() });
      }

      const [existing] = await db
        .select({ id: projectGroups.id })
        .from(projectGroups)
        .where(
          and(
            eq(projectGroups.createdBy, request.user.id),
            eq(projectGroups.name, parsed.data.name),
          ),
        )
        .limit(1);

      if (existing) {
        return reply.code(409).send({ error: 'มี Project Group ชื่อนี้อยู่แล้ว' });
      }

      const [created] = await db
        .insert(projectGroups)
        .values({
          name: parsed.data.name,
          description: parsed.data.description ?? null,
          color: parsed.data.color,
          createdBy: request.user.id,
        })
        .returning();

      return reply.code(201).send({ group: { ...created, projectCount: 0 } });
    },
  );

  app.patch(
    '/api/project-groups/:id',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid group ID' });
      }

      const parsed = updateGroupSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: 'Invalid input', details: parsed.error.flatten() });
      }

      const [existing] = await db
        .select()
        .from(projectGroups)
        .where(
          and(
            eq(projectGroups.id, params.data.id),
            eq(projectGroups.createdBy, request.user.id),
          ),
        )
        .limit(1);

      if (!existing) {
        return reply.code(404).send({ error: 'Project group not found' });
      }

      if (parsed.data.name && parsed.data.name !== existing.name) {
        const [dup] = await db
          .select({ id: projectGroups.id })
          .from(projectGroups)
          .where(
            and(
              eq(projectGroups.createdBy, request.user.id),
              eq(projectGroups.name, parsed.data.name),
            ),
          )
          .limit(1);
        if (dup) {
          return reply.code(409).send({ error: 'มี Project Group ชื่อนี้อยู่แล้ว' });
        }
      }

      const [updated] = await db
        .update(projectGroups)
        .set({
          name: parsed.data.name ?? existing.name,
          description:
            parsed.data.description !== undefined
              ? parsed.data.description
              : existing.description,
          color: parsed.data.color ?? existing.color,
          updatedAt: new Date(),
        })
        .where(eq(projectGroups.id, existing.id))
        .returning();

      return reply.send({ group: updated });
    },
  );

  app.delete(
    '/api/project-groups/:id',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid group ID' });
      }

      const [existing] = await db
        .select({ id: projectGroups.id })
        .from(projectGroups)
        .where(
          and(
            eq(projectGroups.id, params.data.id),
            eq(projectGroups.createdBy, request.user.id),
          ),
        )
        .limit(1);

      if (!existing) {
        return reply.code(404).send({ error: 'Project group not found' });
      }

      await db.delete(projectGroups).where(eq(projectGroups.id, existing.id));
      return reply.code(204).send();
    },
  );
}
