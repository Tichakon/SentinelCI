import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, asc, count, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
  encryptSecret,
  notificationChannels,
  notificationDeliveries,
  projects,
  type Database,
  type ProjectRole,
} from '@scanner/db';
import type { AttemptLimiter } from '../services/attempt-limiter.js';
import type { NotificationConfig } from '../services/notifications/config.js';
import { DeliveryError, validateNotificationUrl } from '../services/notifications/http.js';
import { isAllowedRecipient, type Sender } from '../services/notifications/sender.js';
import { denyRole, getProjectAccess } from '../services/project-access.js';
import { authenticate } from './auth.js';

const MAX_PER_PROJECT = 10;
const TESTS = { limit: 10, windowSec: 10 * 60 };

const projectParams = z.object({ id: z.string().uuid() });
const channelParams = projectParams.extend({ channelId: z.string().uuid() });
const shared = {
  name: z.string().trim().min(1).max(80),
  events: z
    .array(z.enum(['scan_failed', 'new_critical_high', 'scan_completed']))
    .min(1)
    .transform((events) => [...new Set(events)]),
  enabled: z.boolean().default(true),
  // Left out when editing: keep the stored address
  url: z.string().trim().min(1).max(4000).optional(),
  recipients: z
    .array(z.string().trim().toLowerCase().email().max(255))
    .min(1)
    .max(10)
    .transform((list) => [...new Set(list)])
    .optional(),
};
const createSchema = z.object({ type: z.enum(['webhook', 'teams', 'email']), ...shared });
const updateSchema = z.object(shared);

export interface NotificationRouteOptions {
  config: NotificationConfig;
  vaultKey: string;
  send: Sender;
  limiter: AttemptLimiter;
}

export async function registerNotificationRoutes(
  app: FastifyInstance,
  db: Database,
  { config, vaultKey, send, limiter }: NotificationRouteOptions,
): Promise<void> {
  async function authorize(
    request: FastifyRequest,
    reply: FastifyReply,
    projectId: string,
    needed: ProjectRole,
  ) {
    const [project] = await db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    const access = project ? await getProjectAccess(db, project.id, request.user) : null;
    const denied = denyRole(access?.role, needed, 'Project not found');
    if (denied) {
      void reply.code(denied.code).send(denied.body);
      return null;
    }
    return { project: project!, role: access!.role };
  }

  async function findChannel(projectId: string, id: string) {
    const [row] = await db
      .select()
      .from(notificationChannels)
      .where(and(eq(notificationChannels.id, id), eq(notificationChannels.projectId, projectId)))
      .limit(1);
    return row;
  }

  /** Never contains the webhook address: it cannot be read back, only replaced. */
  async function answer(projectId: string, role: ProjectRole) {
    const rows = await db
      .select()
      .from(notificationChannels)
      .where(eq(notificationChannels.projectId, projectId))
      .orderBy(asc(notificationChannels.createdAt), asc(notificationChannels.id));
    const last =
      rows.length > 0
        ? await db
            .selectDistinctOn([notificationDeliveries.channelId])
            .from(notificationDeliveries)
            .where(inArray(notificationDeliveries.channelId, rows.map((r) => r.id)))
            .orderBy(notificationDeliveries.channelId, desc(notificationDeliveries.createdAt))
        : [];
    return {
      emailAvailable: config.smtp !== null,
      channels: rows.map((c) => {
        const d = last.find((x) => x.channelId === c.id);
        return {
          id: c.id,
          type: c.type,
          name: c.name,
          urlHost: c.urlHost,
          recipientCount: c.recipients?.length ?? 0,
          recipients: role === 'owner' ? c.recipients : null,
          events: c.events,
          enabled: c.enabled,
          lastDelivery: d
            ? { status: d.status, error: d.lastError, at: d.updatedAt, test: d.scanId === null }
            : null,
        };
      }),
    };
  }

  /** The stored target of a channel, `{}` to keep the current one, or an error. */
  function parseTarget(
    type: 'webhook' | 'teams' | 'email',
    input: { url?: string; recipients?: string[] },
    required: boolean,
  ): { error: string } | { target: Partial<typeof notificationChannels.$inferInsert> } {
    if (type === 'email') {
      if (!config.smtp) {
        // An existing channel can still be renamed or turned off
        if (!required) return { target: {} };
        return { error: 'Email is not set up on this server' };
      }
      if (!input.recipients) {
        return required ? { error: 'Recipients are required' } : { target: {} };
      }
      if (!input.recipients.every((r) => isAllowedRecipient(r, config))) {
        return { error: 'Recipient domain is not allowed' };
      }
      return { target: { recipients: input.recipients } };
    }
    if (!input.url) {
      return required ? { error: 'URL is required' } : { target: {} };
    }
    try {
      const url = validateNotificationUrl(input.url, config.internalHosts);
      return { target: { encryptedUrl: encryptSecret(url.toString(), vaultKey), urlHost: url.hostname } };
    } catch {
      return { error: 'This address is not allowed' };
    }
  }

  app.get('/api/projects/:id/notifications', { preHandler: authenticate }, async (request, reply) => {
    const params = projectParams.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'Invalid project ID' });
    }
    const allowed = await authorize(request, reply, params.data.id, 'viewer');
    return allowed ? reply.send(await answer(params.data.id, allowed.role)) : reply;
  });

  app.post('/api/projects/:id/notifications', { preHandler: authenticate }, async (request, reply) => {
    const params = projectParams.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'Invalid project ID' });
    }
    const allowed = await authorize(request, reply, params.data.id, 'owner');
    if (!allowed) {
      return reply;
    }
    const parsed = createSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid input', details: parsed.error.flatten() });
    }
    const [existing] = await db
      .select({ total: count() })
      .from(notificationChannels)
      .where(eq(notificationChannels.projectId, params.data.id));
    if (Number(existing?.total ?? 0) >= MAX_PER_PROJECT) {
      return reply.code(409).send({ error: `A project can have up to ${MAX_PER_PROJECT} channels` });
    }
    const { type, name, events, enabled } = parsed.data;
    const result = parseTarget(type, parsed.data, true);
    if ('error' in result) {
      return reply.code(400).send(result);
    }
    await db
      .insert(notificationChannels)
      .values({ projectId: params.data.id, type, name, events, enabled, ...result.target });
    return reply.code(201).send(await answer(params.data.id, allowed.role));
  });

  app.put(
    '/api/projects/:id/notifications/:channelId',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = channelParams.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid ID' });
      }
      const allowed = await authorize(request, reply, params.data.id, 'owner');
      if (!allowed) {
        return reply;
      }
      const parsed = updateSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid input', details: parsed.error.flatten() });
      }
      const channel = await findChannel(params.data.id, params.data.channelId);
      if (!channel) {
        return reply.code(404).send({ error: 'Channel not found' });
      }
      const { name, events, enabled } = parsed.data;
      const result = parseTarget(channel.type, parsed.data, false);
      if ('error' in result) {
        return reply.code(400).send(result);
      }
      await db
        .update(notificationChannels)
        .set({ name, events, enabled, ...result.target, updatedAt: new Date() })
        .where(eq(notificationChannels.id, channel.id));
      return reply.send(await answer(params.data.id, allowed.role));
    },
  );

  app.delete(
    '/api/projects/:id/notifications/:channelId',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = channelParams.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid ID' });
      }
      if (!(await authorize(request, reply, params.data.id, 'owner'))) {
        return reply;
      }
      const channel = await findChannel(params.data.id, params.data.channelId);
      if (!channel) {
        return reply.code(404).send({ error: 'Channel not found' });
      }
      await db.delete(notificationChannels).where(eq(notificationChannels.id, channel.id));
      return reply.code(204).send();
    },
  );

  app.post(
    '/api/projects/:id/notifications/:channelId/test',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = channelParams.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid ID' });
      }
      const allowed = await authorize(request, reply, params.data.id, 'owner');
      if (!allowed) {
        return reply;
      }
      const channel = await findChannel(params.data.id, params.data.channelId);
      if (!channel) {
        return reply.code(404).send({ error: 'Channel not found' });
      }
      const attempt = await limiter.take([{ key: `notify-test:${request.user.id}`, ...TESTS }]);
      if (!attempt.allowed) {
        return reply
          .code(429)
          .header('Retry-After', String(attempt.retryAfterSec))
          .send({ error: 'Too many attempts. Try again later.', retryAfterSeconds: attempt.retryAfterSec });
      }
      let error: string | null = null;
      try {
        await send(channel, {
          test: true,
          events: [],
          project: allowed.project,
          scan: {
            id: '',
            branch: '',
            commitSha: null,
            status: 'test',
            trigger: 'manual',
            finishedAt: null,
            url: `${config.webPublicUrl}/projects/${allowed.project.id}`,
          },
          severity: { critical: 0, high: 0, medium: 0, low: 0, info: 0, total: 0 },
          newFindings: null,
          warnings: [],
        });
      } catch (err) {
        error = err instanceof DeliveryError ? err.code : 'internal_error';
      }
      await db.insert(notificationDeliveries).values({
        channelId: channel.id,
        events: [],
        status: error ? 'failed' : 'sent',
        attempts: 1,
        lastError: error,
      });
      return reply.send(await answer(params.data.id, allowed.role));
    },
  );
}
