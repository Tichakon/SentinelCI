import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import { eq } from 'drizzle-orm';
import {
  decryptSecret,
  notificationChannels,
  notificationDeliveries,
  projectMembers,
  projects,
  scanFindings,
  scans,
  users,
  type Database,
  type ProjectRole,
} from '@scanner/db';
import { createTestDb } from '@scanner/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAttemptLimiter, createMemoryAttemptStore } from '../services/attempt-limiter.js';
import { loadNotificationConfig } from '../services/notifications/config.js';
import { deliverNotifications, queueNotifications, RETRY_DELAYS_MS } from '../services/notifications/dispatcher.js';
import { DeliveryError } from '../services/notifications/http.js';
import { emailContent, teamsPayload, webhookPayload } from '../services/notifications/message.js';
import { createSender, type Sender } from '../services/notifications/sender.js';
import type { QueueService } from '../services/queue.js';
import { registerNotificationRoutes } from './notifications.js';
import { registerProjectRoutes } from './projects.js';
import { registerScanRoutes } from './scans.js';

const KEY = 'ab'.repeat(32);
const SECRET_URL = 'https://hooks.example.com/workflow?sig=TOPSECRET';
const config = loadNotificationConfig({
  SMTP_HOST: 'mail',
  SMTP_FROM: 'scanner@example.com',
  NOTIFY_EMAIL_DOMAINS: 'example.com',
  WEB_PUBLIC_URL: 'https://sentinel.example.com/',
});
type Actor = { id: string; token: string };
let db: Database;
let close: () => Promise<void>;
let app: FastifyInstance;
let who: Record<ProjectRole | 'outsider' | 'admin', Actor>;
let project: string;
let clock = Date.now();
const send = vi.fn<Sender>(async () => {});
const log = { info: vi.fn(), error: vi.fn() };
const base = () => `/api/projects/${project}/notifications`;
const WEBHOOK = { type: 'webhook', name: 'hook', url: SECRET_URL, events: ['scan_failed', 'new_critical_high'] };

async function call(actor: Actor, method: string, url: string, payload?: object) {
  const res = await app.inject({
    method: method as 'GET',
    url,
    headers: { authorization: `Bearer ${actor.token}` },
    ...(payload ? { payload } : {}),
  });
  return { status: res.statusCode, text: res.body, body: res.body ? res.json() : null };
}
async function addChannel(over: object = {}) {
  const res = await call(who.owner, 'POST', base(), { ...WEBHOOK, ...over });
  expect(res.status, res.text).toBe(201);
  return res.body.channels.at(-1).id as string;
}
async function addScan(status: string, findings: Array<[string, string]> = [], over: Partial<typeof scans.$inferInsert> = {}) {
  clock += 1000;
  const [scan] = await db
    .insert(scans)
    .values({
      projectId: project,
      repoUrl: 'https://example.com/app',
      branch: 'main',
      status,
      notifyPending: true,
      reportedTools: ['Trivy'],
      createdAt: new Date(clock),
      ...over,
    })
    .returning();
  if (findings.length > 0) {
    await db
      .insert(scanFindings)
      .values(findings.map(([severity, title]) => ({ scanId: scan!.id, tool: 'Trivy', severity, title })));
  }
  return scan!.id;
}
const deliveries = () => db.select().from(notificationDeliveries);
const deliver = (now = new Date()) => deliverNotifications(db, send, config.webPublicUrl, log, now);

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  app = Fastify();
  await app.register(jwt, { secret: 'test-secret-for-notifications' });
  await registerProjectRoutes(app, db);
  await registerScanRoutes(app, db, {} as QueueService);
  await registerNotificationRoutes(app, db, {
    config,
    vaultKey: KEY,
    send: (channel, message) => send(channel, message),
    limiter: createAttemptLimiter(createMemoryAttemptStore()),
  });
  await app.ready();
}, 30_000);
afterAll(async () => {
  await app.close();
  await close();
});
beforeEach(async () => {
  vi.clearAllMocks();
  send.mockImplementation(async () => {});
  for (const table of [scans, projects, users]) await db.delete(table);
  const add = async (name: string, role: 'admin' | 'member' = 'member') => {
    const email = `${name}@example.com`;
    const [row] = await db.insert(users).values({ email, passwordHash: 'x', role }).returning();
    return { id: row!.id, token: app.jwt.sign({ id: row!.id, email, role }) };
  };
  who = {
    owner: await add('owner'),
    editor: await add('editor'),
    viewer: await add('viewer'),
    outsider: await add('outsider'),
    admin: await add('admin', 'admin'),
  };
  const [row] = await db.insert(projects).values({ name: 'app', repoUrl: 'https://example.com/app', createdBy: who.owner.id }).returning();
  project = row!.id;
  await db.insert(projectMembers).values(
    (['owner', 'editor', 'viewer'] as const).map((role) => ({ projectId: project, userId: who[role].id, role })),
  );
});

describe('channel routes', () => {
  it('lets only owners and admins change or test channels', async () => {
    const id = await addChannel();
    for (const [actor, code] of [[who.editor, 403], [who.viewer, 403], [who.outsider, 404]] as const) {
      expect((await call(actor, 'POST', base(), WEBHOOK)).status).toBe(code);
      expect((await call(actor, 'PUT', `${base()}/${id}`, WEBHOOK)).status).toBe(code);
      expect((await call(actor, 'POST', `${base()}/${id}/test`)).status).toBe(code);
      expect((await call(actor, 'DELETE', `${base()}/${id}`)).status).toBe(code);
    }
    expect((await call(who.outsider, 'GET', base())).status).toBe(404);
    expect((await call(who.viewer, 'GET', base())).body.channels).toHaveLength(1);
    expect((await call(who.admin, 'DELETE', `${base()}/${id}`)).status).toBe(204);
  });

  it('stores the address encrypted and never returns it', async () => {
    const id = await addChannel();
    const [row] = await db.select().from(notificationChannels);
    expect(row!.encryptedUrl).not.toContain('TOPSECRET');
    expect(decryptSecret(row!.encryptedUrl!, KEY)).toBe(SECRET_URL);
    for (const res of [
      await call(who.owner, 'GET', base()),
      await call(who.owner, 'PUT', `${base()}/${id}`, { name: 'renamed', events: ['scan_failed'] }),
      await call(who.owner, 'POST', `${base()}/${id}/test`),
    ]) {
      expect(res.text).not.toContain('TOPSECRET');
      expect(res.body.channels[0].urlHost).toBe('hooks.example.com');
    }
    // Editing without a new address keeps the old one
    expect(decryptSecret((await db.select().from(notificationChannels))[0]!.encryptedUrl!, KEY)).toBe(SECRET_URL);
  });

  it('rejects internal addresses, foreign recipients and incomplete channels', async () => {
    const id = await addChannel();
    for (const bad of [
      { url: 'http://redis:6379' },
      { url: 'https://10.0.0.1/' },
      { url: undefined },
      { events: [] },
      { type: 'email', recipients: undefined },
      { type: 'email', recipients: ['a@elsewhere.test'] },
    ]) {
      expect((await call(who.owner, 'POST', base(), { ...WEBHOOK, ...bad })).status).toBe(400);
    }
    expect((await call(who.owner, 'PUT', `${base()}/${id}`, { ...WEBHOOK, url: 'https://127.0.0.1/' })).status).toBe(400);
  });

  it('lets an email channel be turned off after SMTP was removed', async () => {
    const id = await addChannel({ type: 'email', recipients: ['a@example.com'] });
    const { smtp } = config;
    config.smtp = null;
    try {
      const off = { name: 'm', events: ['scan_failed'], enabled: false, recipients: ['a@example.com'] };
      expect((await call(who.owner, 'PUT', `${base()}/${id}`, off)).body.channels[0].enabled).toBe(false);
    } finally {
      config.smtp = smtp;
    }
  });

  it('shows recipients to owners only', async () => {
    await addChannel({ type: 'email', recipients: ['A@example.com', 'a@example.com'] });
    expect((await call(who.owner, 'GET', base())).body.channels[0].recipients).toEqual(['a@example.com']);
    expect((await call(who.viewer, 'GET', base())).body.channels[0]).toMatchObject({ recipients: null, recipientCount: 1 });
  });

  it('records the result of a test message', async () => {
    const id = await addChannel();
    send.mockRejectedValueOnce(new DeliveryError('http_404', true));
    const failed = await call(who.owner, 'POST', `${base()}/${id}/test`);
    expect(failed.body.channels[0].lastDelivery).toMatchObject({ status: 'failed', error: 'http_404', test: true });
    expect((await call(who.owner, 'POST', `${base()}/${id}/test`)).body.channels[0].lastDelivery.status).toBe('sent');
    expect(send.mock.calls[0]![1].test).toBe(true);
  });

  it('disappears with its project and stays gone', async () => {
    await addChannel();
    await addScan('failed');
    await queueNotifications(db);
    expect((await call(who.owner, 'DELETE', `/api/projects/${project}`)).status).toBeLessThan(300);
    await call(who.owner, 'GET', '/api/projects');
    expect(await db.select().from(notificationChannels)).toEqual([]);
    expect(await deliveries()).toEqual([]);
    await deliver();
    expect(send).not.toHaveBeenCalled();
  });
});

describe('choosing events', () => {
  const eventsAfter = async () => {
    await queueNotifications(db);
    return (await deliveries()).map((d) => d.events);
  };

  it('reports failed scans, but not successful ones, by default', async () => {
    await addChannel();
    await addScan('completed');
    expect(await eventsAfter()).toEqual([]);
    await addScan('failed');
    expect(await eventsAfter()).toEqual([['scan_failed']]);
  });

  it('reports only critical and high findings that are new', async () => {
    await addChannel();
    await addScan('completed', [['critical', 'old']]);
    await addScan('completed', [['critical', 'old'], ['medium', 'fresh medium']]);
    expect(await eventsAfter()).toEqual([]);
    await addScan('completed', [['critical', 'old'], ['high', 'fresh']]);
    expect(await eventsAfter()).toEqual([['new_critical_high']]);
  });

  it('does not call everything new without an earlier scan or when the tool did not run before', async () => {
    await addChannel();
    await addScan('completed', [['critical', 'a']], { reportedTools: ['Trivy'], branch: 'other' });
    await addScan('completed', [], { reportedTools: [] });
    await addScan('completed', [['critical', 'a']]);
    expect(await eventsAfter()).toEqual([]);
  });

  it('still reports a new finding when its tool failed in the scan before', async () => {
    await addChannel();
    const base = await addScan('completed', [['critical', 'old']]);
    await addScan('completed', [], { reportedTools: [] });
    const last = await addScan('completed', [['critical', 'old'], ['critical', 'fresh']]);
    expect(await eventsAfter()).toEqual([['new_critical_high']]);
    const { body } = await call(who.viewer, 'GET', `/api/scans/${last}/comparison`);
    expect(body.comparison).toMatchObject({
      counts: { new: 1, existing: 1, fixed: 0, uncompared: 0 },
      missingTools: [],
      olderTools: [{ tool: 'Trivy', scanId: base }],
    });
  });

  it('stays silent for cancelled, unfinished and older scans and for channels turned off', async () => {
    await addChannel({ events: ['scan_completed'] });
    await addChannel({ events: ['scan_completed'], enabled: false });
    await addScan('cancelled');
    await addScan('running');
    await addScan('completed', [], { notifyPending: false });
    expect(await eventsAfter()).toEqual([]);
    await addScan('failed');
    expect(await eventsAfter()).toEqual([['scan_completed']]);
  });

  it('queues each scan once', async () => {
    await addChannel();
    await addScan('failed');
    await Promise.all([queueNotifications(db), queueNotifications(db)]);
    await queueNotifications(db);
    expect(await deliveries()).toHaveLength(1);
  });
});

describe('delivering', () => {
  const later = (ms: number) => new Date(Date.now() + ms);

  it('sends once with the facts of the scan', async () => {
    await addChannel();
    await addScan('completed', [['high', 'old']]);
    const id = await addScan('failed', [['high', 'old'], ['critical', 'x']], { summaryCountsJson: { critical: 1, high: 1 }, errorMessage: 'token=abc' });
    await queueNotifications(db);
    await Promise.all([deliver(), deliver()]);
    await deliver(later(86_400_000));
    expect(send).toHaveBeenCalledTimes(1);
    const message = send.mock.calls[0]![1];
    expect(message).toMatchObject({
      events: ['scan_failed', 'new_critical_high'],
      newFindings: { critical: 1, high: 0, uncompared: 0 },
      severity: { critical: 1, high: 1, medium: 0 },
      scan: { url: `https://sentinel.example.com/scans/${id}` },
    });
    for (const out of [webhookPayload(message), teamsPayload(message), emailContent(message)]) {
      expect(JSON.stringify(out)).not.toContain('token=abc');
    }
    expect((await deliveries())[0]!.status).toBe('sent');
  });

  it('retries with growing pauses, then gives up without touching the scan', async () => {
    await addChannel();
    const id = await addScan('failed');
    await queueNotifications(db);
    send.mockRejectedValue(new DeliveryError('http_503', false));
    let now = later(0);
    await deliver(now);
    await deliver(now);
    expect(send).toHaveBeenCalledTimes(1);
    for (const pause of RETRY_DELAYS_MS) {
      expect((await deliveries())[0]).toMatchObject({ status: 'pending', lastError: 'http_503' });
      now = new Date(now.getTime() + pause);
      await deliver(now);
    }
    expect(send).toHaveBeenCalledTimes(RETRY_DELAYS_MS.length + 1);
    expect((await deliveries())[0]!.status).toBe('failed');
    await deliver(later(864_000_000));
    expect(send).toHaveBeenCalledTimes(RETRY_DELAYS_MS.length + 1);
    expect((await db.select().from(scans).where(eq(scans.id, id)))[0]!.status).toBe('failed');
  });

  it('does not claim zero findings when nothing was scanned, and passes warnings on', async () => {
    await addChannel({ events: ['scan_completed'] });
    await addScan('completed', [], { summaryCountsJson: {} });
    await addScan('failed', [], { reportedTools: null });
    await addScan('completed', [['high', 'x']], { ignorePaths: ['a'], summaryCountsJson: { high: 1 } });
    await queueNotifications(db);
    await deliver();
    const sent = send.mock.calls.map((c) => c[1]);
    expect(sent.find((m) => m.scan.status === 'failed')).toMatchObject({ severity: null, newFindings: null });
    const warned = sent.find((m) => m.severity?.high === 1)!;
    expect(warned.warnings).toEqual(['ignore_paths_changed']);
    expect(emailContent(warned).text).toContain('Ignore Paths');
  });

  it('does not repeat hopeless attempts', async () => {
    await addChannel();
    await addScan('failed');
    await queueNotifications(db);
    send.mockRejectedValue(new DeliveryError('http_410', true));
    await deliver();
    expect((await deliveries())[0]).toMatchObject({ status: 'failed', attempts: 1 });
  });

  it('checks the address again when sending', async () => {
    const id = await addChannel();
    const strict = createSender(config, 'cd'.repeat(32));
    const [channel] = await db.select().from(notificationChannels).where(eq(notificationChannels.id, id));
    await expect(strict(channel!, {} as never)).rejects.toMatchObject({ code: 'address_unusable', permanent: true });
  });

  it('shows names literally', async () => {
    await db.update(projects).set({ name: '<b>x</b>\r\nBcc: y [a](http://evil)' });
    await addChannel();
    await addScan('failed');
    await queueNotifications(db);
    await deliver();
    const mail = emailContent(send.mock.calls[0]![1]);
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.html).not.toContain('<b>x');
    expect(JSON.stringify(teamsPayload(send.mock.calls[0]![1]))).not.toContain('"TextBlock"');
  });
});

describe('GET /api/scans/:id/comparison', () => {
  const compare = async (actor: Actor, id: string) => (await call(actor, 'GET', `/api/scans/${id}/comparison`));

  it('compares with the last successful scan of the same branch', async () => {
    const first = await addScan('completed', [['high', 'kept'], ['low', 'gone']]);
    await addScan('failed', []);
    await addScan('completed', [['high', 'elsewhere']], { branch: 'dev' });
    const last = await addScan('completed', [['high', 'kept'], ['high', 'fresh']], { ignorePaths: ['docs'] });
    const { body, status } = await compare(who.viewer, last);
    expect(status).toBe(200);
    expect(body.comparison).toMatchObject({
      baseline: { id: first },
      counts: { new: 1, existing: 1, fixed: 1, uncompared: 0 },
      warnings: ['ignore_paths_changed'],
      missingTools: [],
    });
    expect(body.comparison.fixed[0].title).toBe('gone');
    expect(Object.values(body.comparison.statuses).sort()).toEqual(['existing', 'new']);
    expect((await compare(who.viewer, first)).body.comparison).toBeNull();
    expect((await compare(who.outsider, last)).status).toBe(404);
  });

  it('has nothing to say about running scans or another repository', async () => {
    await addScan('completed', [], { repoUrl: 'https://example.com/other' });
    expect((await compare(who.owner, await addScan('completed'))).body.comparison).toBeNull();
    expect((await compare(who.owner, await addScan('running'))).body.comparison).toBeNull();
  });
});
