import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import { eq } from 'drizzle-orm';
import {
  credentials,
  projectMembers,
  projects,
  scans,
  scanSchedules,
  systemPolicies,
  templates,
  users,
  type Database,
  type ProjectRole,
} from '@scanner/db';
import { createTestDb } from '@scanner/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { requeueLostScans, runDueSchedules } from '../services/scan-scheduler.js';
import { registerProjectRoutes } from './projects.js';
import { registerScanScheduleRoutes } from './scan-schedules.js';
import { registerSettingsRoutes } from './settings.js';
import { registerTemplateRoutes } from './templates.js';

type Actor = { id: string; token: string };
let db: Database;
let close: () => Promise<void>;
let app: FastifyInstance;
let who: Record<ProjectRole | 'outsider' | 'admin', Actor>;
let project: string;
const enqueue = vi.fn(async (_id: string) => {});
const log = { info: vi.fn(), error: vi.fn() };
const DAILY = { branch: 'main', frequency: 'daily', timeOfDay: '02:00', timezone: 'Asia/Bangkok' };
const base = () => `/api/projects/${project}/schedules`;

async function call(actor: Actor, method: string, url: string, payload?: object) {
  const res = await app.inject({
    method: method as 'GET',
    url,
    headers: { authorization: `Bearer ${actor.token}` },
    ...(payload ? { payload } : {}),
  });
  return { status: res.statusCode, body: res.body ? res.json() : null };
}
async function addCredential(owner: Actor) {
  const [row] = await db
    .insert(credentials)
    .values({ name: 'pat', type: 'git_pat', encryptedPayload: 'x', createdBy: owner.id })
    .returning();
  return row!.id;
}
async function create(actor: Actor, over: object = {}) {
  const res = await call(actor, 'POST', base(), { ...DAILY, ...over });
  expect(res.status).toBe(201);
  return res.body.schedules.at(-1).id as string;
}
const stored = async (id: string) =>
  (await db.select().from(scanSchedules).where(eq(scanSchedules.id, id)))[0]!;
const makeDue = (id: string, when = new Date(Date.now() - 1000)) =>
  db.update(scanSchedules).set({ nextRunAt: when }).where(eq(scanSchedules.id, id));
const run = (now?: Date) => runDueSchedules(db, enqueue, log, now);

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  app = Fastify();
  await app.register(jwt, { secret: 'test-secret-for-schedules' });
  await registerProjectRoutes(app, db);
  await registerScanScheduleRoutes(app, db);
  await registerSettingsRoutes(app, db);
  await registerTemplateRoutes(app, db, 'ab'.repeat(32));
  await app.ready();
}, 30_000);
afterAll(async () => {
  await app.close();
  await close();
});
beforeEach(async () => {
  vi.clearAllMocks();
  for (const table of [scans, projects, credentials, templates, systemPolicies, users]) await db.delete(table);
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
  const [row] = await db
    .insert(projects)
    .values({ name: 'app', repoUrl: 'https://example.com/team/app', ignorePaths: ['docs'], createdBy: who.owner.id })
    .returning();
  project = row!.id;
  await db.insert(projectMembers).values(
    (['owner', 'editor', 'viewer'] as const).map((role) => ({ projectId: project, userId: who[role].id, role })),
  );
});

describe('schedule routes', () => {
  it('lets editors change schedules, viewers read them and hides them from others', async () => {
    const id = await create(who.editor);
    expect((await call(who.viewer, 'GET', base())).body.schedules).toHaveLength(1);
    expect((await call(who.outsider, 'GET', base())).status).toBe(404);
    for (const [actor, code] of [[who.viewer, 403], [who.outsider, 404]] as const) {
      expect((await call(actor, 'POST', base(), DAILY)).status).toBe(code);
      expect((await call(actor, 'PUT', `${base()}/${id}`, DAILY)).status).toBe(code);
      expect((await call(actor, 'PATCH', `${base()}/${id}`, { enabled: false })).status).toBe(code);
      expect((await call(actor, 'DELETE', `${base()}/${id}`)).status).toBe(code);
    }
    expect((await call(who.admin, 'DELETE', `${base()}/${id}`)).status).toBe(204);
    expect((await call(who.owner, 'GET', base())).body.schedules).toEqual([]);
  });

  it('rejects invalid times and other people\'s credentials', async () => {
    for (const bad of [
      { timeOfDay: '24:00' },
      { timeOfDay: '2:00' },
      { timezone: 'Mars/Base' },
      { frequency: 'weekly' },
      { branch: ' ' },
      { templateId: project },
      { credentialId: await addCredential(who.owner) },
    ]) {
      expect((await call(who.editor, 'POST', base(), { ...DAILY, ...bad })).status).toBe(400);
    }
  });

  it('does not reach a schedule through another project', async () => {
    const id = await create(who.owner);
    const [other] = await db.insert(projects).values({ name: 'b', repoUrl: 'https://example.com/b' }).returning();
    await db.insert(projectMembers).values({ projectId: other!.id, userId: who.editor.id, role: 'owner' });
    expect((await call(who.editor, 'DELETE', `/api/projects/${other!.id}/schedules/${id}`)).status).toBe(404);
  });

  it('hides the name of a credential the reader cannot use', async () => {
    await create(who.owner, { credentialId: await addCredential(who.owner) });
    const [seen] = (await call(who.viewer, 'GET', base())).body.schedules;
    expect(seen).toMatchObject({ credentialId: null, credentialName: null, usesCredential: true });
  });

  it('makes whoever saves or turns on a schedule responsible, but not whoever turns it off', async () => {
    const id = await create(who.owner);
    await call(who.editor, 'PATCH', `${base()}/${id}`, { enabled: false });
    expect(await stored(id)).toMatchObject({ enabled: false, responsibleUserId: who.owner.id });
    await call(who.editor, 'PATCH', `${base()}/${id}`, { enabled: true });
    expect(await stored(id)).toMatchObject({ enabled: true, responsibleUserId: who.editor.id });
    await call(who.owner, 'PUT', `${base()}/${id}`, DAILY);
    expect((await stored(id)).responsibleUserId).toBe(who.owner.id);
  });

  it('does not turn on a schedule with a credential the caller cannot use', async () => {
    const id = await create(who.owner, { credentialId: await addCredential(who.owner) });
    expect((await call(who.editor, 'PATCH', `${base()}/${id}`, { enabled: true })).status).toBe(409);
    expect((await stored(id)).responsibleUserId).toBe(who.owner.id);
  });

  it('offers the default time zone from the settings and keeps existing schedules', async () => {
    expect((await call(who.viewer, 'GET', base())).body.defaultTimezone).toBe('Asia/Bangkok');
    await create(who.owner);
    expect((await call(who.admin, 'PUT', '/api/settings/policy', { defaultTimezone: 'Nope/Zone' })).status).toBe(400);
    expect((await call(who.admin, 'PUT', '/api/settings/policy', { defaultTimezone: 'Asia/Tokyo' })).status).toBe(200);
    // Saving something else must not reset it
    await call(who.admin, 'PUT', '/api/settings/policy', { imageAllowlist: ['alpine'] });
    const { defaultTimezone, schedules } = (await call(who.viewer, 'GET', base())).body;
    expect(defaultTimezone).toBe('Asia/Tokyo');
    expect(schedules[0].timezone).toBe('Asia/Bangkok');
  });

  it('disappears with its project and stays gone', async () => {
    const id = await create(who.owner);
    await makeDue(id);
    const [scanId] = await run();
    expect((await call(who.owner, 'DELETE', `/api/projects/${project}`)).status).toBeLessThan(300);
    await call(who.owner, 'GET', '/api/projects');
    expect(await db.select().from(scanSchedules)).toEqual([]);
    expect((await db.select().from(scans).where(eq(scans.id, scanId!)))[0]!.scheduleId).toBeNull();
    expect(await run()).toEqual([]);
  });
});

describe('running schedules', () => {
  it('starts a due scan as the responsible user and plans the next one', async () => {
    const credentialId = await addCredential(who.editor);
    const id = await create(who.editor, { credentialId, branch: 'develop' });
    expect(await run()).toEqual([]);
    await makeDue(id);
    const [scanId] = await run();
    expect(enqueue).toHaveBeenCalledWith(scanId);
    expect((await db.select().from(scans))[0]).toMatchObject({
      id: scanId,
      projectId: project,
      branch: 'develop',
      credentialId,
      ignorePaths: ['docs'],
      trigger: 'schedule',
      scheduleId: id,
      createdBy: who.editor.id,
      notifyPending: true,
      status: 'queued',
    });
    expect((await stored(id)).nextRunAt.getTime()).toBeGreaterThan(Date.now());
    expect((await call(who.viewer, 'GET', base())).body.schedules[0].lastScan.id).toBe(scanId);
  });

  it('scans once when two instances check at the same time', async () => {
    await makeDue(await create(who.owner));
    const results = await Promise.all([run(), run()]);
    expect(results.flat()).toHaveLength(1);
  });

  it('makes up for several missed runs with one scan', async () => {
    await makeDue(await create(who.owner), new Date(Date.now() - 5 * 86_400_000));
    expect(await run()).toHaveLength(1);
    expect(await run()).toEqual([]);
  });

  it('skips a run while the previous scan is unfinished', async () => {
    const id = await create(who.owner);
    await makeDue(id);
    const [first] = await run();
    await makeDue(id);
    expect(await run()).toEqual([]);
    expect((await stored(id)).enabled).toBe(true);
    await db.update(scans).set({ status: 'completed' }).where(eq(scans.id, first!));
    await makeDue(id);
    expect(await run()).toHaveLength(1);
  });

  it('stops instead of borrowing access from someone else', async () => {
    const cases: Array<[string, () => Promise<unknown>]> = [
      ['user_missing', () => db.delete(users).where(eq(users.id, who.editor.id))],
      ['no_access', () => db.update(projectMembers).set({ role: 'viewer' }).where(eq(projectMembers.userId, who.editor.id))],
      ['no_access', () => db.delete(projectMembers).where(eq(projectMembers.userId, who.editor.id))],
      ['repo_changed', () => db.update(projects).set({ repoUrl: 'https://evil.example/app' })],
      ['credential_unusable', () => db.delete(credentials)],
      ['credential_unusable', () => db.update(credentials).set({ createdBy: who.owner.id })],
      ['template_missing', () => db.delete(templates)],
    ];
    for (const [reason, breakIt] of cases) {
      const [template] = await db.insert(templates).values({ folderPath: 'x', name: 't', yamlContent: 'a: b' }).returning();
      const id = await create(who.editor, { credentialId: await addCredential(who.editor), templateId: template!.id });
      await makeDue(id);
      await breakIt();
      expect(await run()).toEqual([]);
      expect(await stored(id)).toMatchObject({ enabled: false, pausedReason: reason });
      const [shown] = (await call(who.owner, 'GET', base())).body.schedules;
      expect(shown).toMatchObject({ usesTemplate: true });
      // Restore for the next case
      await db.delete(scanSchedules);
      await db.update(projects).set({ repoUrl: 'https://example.com/team/app' });
      if (reason === 'user_missing') {
        const email = 'editor@example.com';
        const [row] = await db.insert(users).values({ email, passwordHash: 'x' }).returning();
        who.editor = { id: row!.id, token: app.jwt.sign({ id: row!.id, email, role: 'member' }) };
      }
      await db.delete(projectMembers).where(eq(projectMembers.userId, who.editor.id));
      await db.insert(projectMembers).values({ projectId: project, userId: who.editor.id, role: 'editor' });
    }
    expect(await db.select().from(scans)).toEqual([]);
  });

  it('puts a scan back that was lost from the queue', async () => {
    const id = await create(who.owner);
    await makeDue(id);
    const [scanId] = await run();
    enqueue.mockClear();
    await requeueLostScans(db, enqueue);
    expect(enqueue).not.toHaveBeenCalled();
    await db.update(scans).set({ createdAt: new Date(Date.now() - 10 * 60_000) });
    await requeueLostScans(db, enqueue);
    expect(enqueue.mock.calls).toEqual([[scanId]]);
    await db.update(scans).set({ status: 'cancelled' });
    enqueue.mockClear();
    await requeueLostScans(db, enqueue);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('does not leave a scan waiting forever when the queue is down', async () => {
    const id = await create(who.owner);
    await makeDue(id);
    enqueue.mockRejectedValueOnce(new Error('redis down'));
    expect(await run()).toEqual([]);
    expect((await db.select().from(scans))[0]!.status).toBe('failed');
    await makeDue(id);
    expect(await run()).toHaveLength(1);
  });
});
