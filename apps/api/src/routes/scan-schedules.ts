import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, asc, count, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
  credentials,
  DEFAULT_TIMEZONE,
  projects,
  scans,
  scanSchedules,
  systemPolicies,
  templates,
  users,
  type Database,
  type ProjectRole,
} from '@scanner/db';
import { canUseCredential } from '../services/create-scan.js';
import { denyRole, getProjectAccess } from '../services/project-access.js';
import { isValidTimezone, nextRunAt } from '../services/schedule-time.js';
import { authenticate, canAccessOwnedResource, type JwtUserPayload } from './auth.js';

const MAX_PER_PROJECT = 10;

export const timezoneSchema = z.string().max(64).refine(isValidTimezone, 'Unknown time zone');

const scheduleSchema = z
  .object({
    branch: z.string().trim().min(1).max(120),
    templateId: z.string().uuid().nullable().default(null),
    credentialId: z.string().uuid().nullable().default(null),
    frequency: z.enum(['daily', 'weekly']),
    weekday: z.number().int().min(0).max(6).nullable().default(null),
    timeOfDay: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    timezone: timezoneSchema,
  })
  .refine((s) => s.frequency !== 'weekly' || s.weekday !== null, 'Choose a weekday');
const enabledSchema = z.object({ enabled: z.boolean() });
const projectParams = z.object({ id: z.string().uuid() });
const scheduleParams = projectParams.extend({ scheduleId: z.string().uuid() });

type ScheduleRow = typeof scanSchedules.$inferSelect;

export async function readDefaultTimezone(db: Pick<Database, 'select'>): Promise<string> {
  const [policy] = await db
    .select({ timezone: systemPolicies.defaultTimezone })
    .from(systemPolicies)
    .where(eq(systemPolicies.key, 'default'))
    .limit(1);
  return policy?.timezone ?? DEFAULT_TIMEZONE;
}

async function listSchedules(db: Database, projectId: string, user: JwtUserPayload) {
  const rows = await db
    .select({
      schedule: scanSchedules,
      templateName: templates.name,
      credentialName: credentials.name,
      credentialOwner: credentials.createdBy,
      responsibleEmail: users.email,
    })
    .from(scanSchedules)
    .leftJoin(templates, eq(templates.id, scanSchedules.templateId))
    .leftJoin(credentials, eq(credentials.id, scanSchedules.credentialId))
    .leftJoin(users, eq(users.id, scanSchedules.responsibleUserId))
    .where(eq(scanSchedules.projectId, projectId))
    .orderBy(asc(scanSchedules.createdAt), asc(scanSchedules.id));
  const lastScans =
    rows.length > 0
      ? await db
          .selectDistinctOn([scans.scheduleId], {
            scheduleId: scans.scheduleId,
            id: scans.id,
            status: scans.status,
            createdAt: scans.createdAt,
          })
          .from(scans)
          .where(inArray(scans.scheduleId, rows.map((r) => r.schedule.id)))
          .orderBy(scans.scheduleId, desc(scans.createdAt))
      : [];
  return rows.map(({ schedule: s, templateName, credentialName, credentialOwner, responsibleEmail }) => {
    const last = lastScans.find((x) => x.scheduleId === s.id);
    // Same rule as the project's default credential: another member's name stays hidden
    const credentialUsable = !s.credentialId || canAccessOwnedResource(credentialOwner, user);
    return {
      id: s.id,
      branch: s.branch,
      templateId: s.templateId,
      templateName,
      usesTemplate: s.usesTemplate,
      credentialId: credentialUsable ? s.credentialId : null,
      credentialName: credentialUsable ? credentialName : null,
      credentialUsable,
      usesCredential: s.usesCredential,
      frequency: s.frequency,
      weekday: s.weekday,
      timeOfDay: s.timeOfDay,
      timezone: s.timezone,
      enabled: s.enabled,
      pausedReason: s.pausedReason,
      nextRunAt: s.enabled ? s.nextRunAt : null,
      responsibleEmail,
      lastScan: last ? { id: last.id, status: last.status, createdAt: last.createdAt } : null,
    };
  });
}

export async function registerScanScheduleRoutes(app: FastifyInstance, db: Database): Promise<void> {
  /** The project when the user has the role; otherwise answers the request and returns null. */
  async function authorize(
    request: FastifyRequest,
    reply: FastifyReply,
    projectId: string,
    needed: ProjectRole,
  ) {
    const [project] = await db.select().from(projects).where(eq(projects.id, projectId)).limit(1);
    const access = project ? await getProjectAccess(db, project.id, request.user) : null;
    const denied = denyRole(access?.role, needed, 'Project not found');
    if (denied) {
      void reply.code(denied.code).send(denied.body);
      return null;
    }
    return project!;
  }

  async function findSchedule(projectId: string, id: string): Promise<ScheduleRow | undefined> {
    const [row] = await db
      .select()
      .from(scanSchedules)
      .where(and(eq(scanSchedules.id, id), eq(scanSchedules.projectId, projectId)))
      .limit(1);
    return row;
  }

  /** Values for a schedule saved by this user, who becomes responsible for it. */
  async function prepare(
    input: z.infer<typeof scheduleSchema>,
    project: typeof projects.$inferSelect,
    user: JwtUserPayload,
  ): Promise<{ error: string } | { values: Omit<typeof scanSchedules.$inferInsert, 'projectId'> }> {
    if (input.credentialId && !(await canUseCredential(db, input.credentialId, user))) {
      return { error: 'Selected credential not found' };
    }
    if (input.templateId) {
      const [template] = await db
        .select({ id: templates.id })
        .from(templates)
        .where(eq(templates.id, input.templateId))
        .limit(1);
      if (!template) {
        return { error: 'Selected template not found' };
      }
    }
    const time = { ...input, weekday: input.frequency === 'weekly' ? input.weekday : null };
    const now = new Date();
    return {
      values: {
        ...time,
        repoUrl: project.repoUrl,
        usesTemplate: input.templateId !== null,
        usesCredential: input.credentialId !== null,
        enabled: true,
        pausedReason: null,
        responsibleUserId: user.id,
        nextRunAt: nextRunAt(time, now),
        updatedAt: now,
      },
    };
  }

  const answer = async (request: FastifyRequest, projectId: string) => ({
    schedules: await listSchedules(db, projectId, request.user),
    defaultTimezone: await readDefaultTimezone(db),
  });

  app.get('/api/projects/:id/schedules', { preHandler: authenticate }, async (request, reply) => {
    const params = projectParams.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'Invalid project ID' });
    }
    if (!(await authorize(request, reply, params.data.id, 'viewer'))) {
      return reply;
    }
    return reply.send(await answer(request, params.data.id));
  });

  app.post('/api/projects/:id/schedules', { preHandler: authenticate }, async (request, reply) => {
    const params = projectParams.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'Invalid project ID' });
    }
    const project = await authorize(request, reply, params.data.id, 'editor');
    if (!project) {
      return reply;
    }
    const parsed = scheduleSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid input', details: parsed.error.flatten() });
    }
    const [existing] = await db
      .select({ total: count() })
      .from(scanSchedules)
      .where(eq(scanSchedules.projectId, project.id));
    if (Number(existing?.total ?? 0) >= MAX_PER_PROJECT) {
      return reply.code(409).send({ error: `A project can have up to ${MAX_PER_PROJECT} schedules` });
    }
    const prepared = await prepare(parsed.data, project, request.user);
    if ('error' in prepared) {
      return reply.code(400).send(prepared);
    }
    await db.insert(scanSchedules).values({ ...prepared.values, projectId: project.id });
    return reply.code(201).send(await answer(request, project.id));
  });

  app.put(
    '/api/projects/:id/schedules/:scheduleId',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = scheduleParams.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid ID' });
      }
      const project = await authorize(request, reply, params.data.id, 'editor');
      if (!project) {
        return reply;
      }
      const parsed = scheduleSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid input', details: parsed.error.flatten() });
      }
      const schedule = await findSchedule(project.id, params.data.scheduleId);
      if (!schedule) {
        return reply.code(404).send({ error: 'Schedule not found' });
      }
      const prepared = await prepare(parsed.data, project, request.user);
      if ('error' in prepared) {
        return reply.code(400).send(prepared);
      }
      await db.update(scanSchedules).set(prepared.values).where(eq(scanSchedules.id, schedule.id));
      return reply.send(await answer(request, project.id));
    },
  );

  // Turning a schedule on counts as saving it: the caller becomes responsible for it
  app.patch(
    '/api/projects/:id/schedules/:scheduleId',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = scheduleParams.safeParse(request.params);
      const parsed = enabledSchema.safeParse(request.body);
      if (!params.success || !parsed.success) {
        return reply.code(400).send({ error: 'Invalid input' });
      }
      const project = await authorize(request, reply, params.data.id, 'editor');
      if (!project) {
        return reply;
      }
      const schedule = await findSchedule(project.id, params.data.scheduleId);
      if (!schedule) {
        return reply.code(404).send({ error: 'Schedule not found' });
      }
      if (!parsed.data.enabled) {
        await db
          .update(scanSchedules)
          .set({ enabled: false, updatedAt: new Date() })
          .where(eq(scanSchedules.id, schedule.id));
        return reply.send(await answer(request, project.id));
      }
      const lost =
        (schedule.usesCredential && !schedule.credentialId) ||
        (schedule.usesTemplate && !schedule.templateId);
      const prepared = lost ? null : await prepare(scheduleSchema.parse(schedule), project, request.user);
      if (!prepared || 'error' in prepared) {
        return reply
          .code(409)
          .send({ error: 'Edit the schedule and choose a credential and template you can use' });
      }
      await db.update(scanSchedules).set(prepared.values).where(eq(scanSchedules.id, schedule.id));
      return reply.send(await answer(request, project.id));
    },
  );

  app.delete(
    '/api/projects/:id/schedules/:scheduleId',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = scheduleParams.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid ID' });
      }
      const project = await authorize(request, reply, params.data.id, 'editor');
      if (!project) {
        return reply;
      }
      const schedule = await findSchedule(project.id, params.data.scheduleId);
      if (!schedule) {
        return reply.code(404).send({ error: 'Schedule not found' });
      }
      await db.delete(scanSchedules).where(eq(scanSchedules.id, schedule.id));
      return reply.code(204).send();
    },
  );
}
