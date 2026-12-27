import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import { eq } from 'drizzle-orm';
import {
  credentials,
  credentialShares,
  encryptSecret,
  projectGroups,
  projectMembers,
  projects,
  projectScannerSecrets,
  scanJobs,
  scans,
  users,
  type Database,
} from '@scanner/db';
import { createTestDb } from '@scanner/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueService } from '../services/queue.js';
import { registerEngagementReportRoutes } from './engagement-report.js';
import { registerProjectGroupRoutes } from './project-groups.js';
import { registerProjectMemberRoutes } from './project-members.js';
import { registerProjectRoutes } from './projects.js';
import { registerScanArtifactRoutes } from './scan-artifacts.js';
import { registerScannerSecretRoutes } from './scanner-secrets.js';
import { registerScanRoutes } from './scans.js';
import { registerUserRoutes } from './users.js';

const KEY = 'ab'.repeat(32);
const REPO = 'https://example.com/team/app';
let db: Database;
let close: () => Promise<void>;
let app: FastifyInstance;
let artifactsDir: string;
type Actor = { id: string; email: string; token: string };
type Name = 'owner' | 'editor' | 'viewer' | 'outsider' | 'admin';
let who: Record<Name, Actor>;
let project: string;
let scan: string;

const queue = {
  enqueueScan: vi.fn(async () => {}),
  enqueueRetryDojo: vi.fn(async () => {}),
  cancelScanJob: vi.fn(async () => {}),
  subscribeScanLogs: vi.fn(async () => async () => {}),
} as unknown as QueueService;

async function addUser(name: string, role: 'admin' | 'member' = 'member'): Promise<Actor> {
  const email = `${name}@example.com`;
  const [row] = await db.insert(users).values({ email, passwordHash: 'x', role }).returning();
  return { id: row!.id, email, token: app.jwt.sign({ id: row!.id, email, role }) };
}
async function call(actor: Actor, method: string, url: string, payload?: object) {
  const res = await app.inject({
    method: method as 'GET',
    url,
    headers: { authorization: `Bearer ${actor.token}` },
    ...(payload ? { payload } : {}),
  });
  let body = null;
  try {
    body = res.json();
  } catch {
    // not JSON
  }
  return { status: res.statusCode, body };
}
async function addSecret(owner: Actor, name: string, env: object) {
  const [row] = await db
    .insert(credentials)
    .values({
      name,
      type: 'scanner_secret',
      encryptedPayload: encryptSecret(JSON.stringify(env), KEY),
      createdBy: owner.id,
    })
    .returning();
  return row!.id;
}
const bindings = async () =>
  (await db.select().from(projectScannerSecrets)).map((b) => b.credentialId).sort();
const memberUrl = (user: Actor) => `/api/projects/${project}/members/${user.id}`;
const secretsUrl = () => `/api/projects/${project}/scanner-secrets`;

beforeAll(async () => {
  artifactsDir = await mkdtemp(join(tmpdir(), 'members-'));
  vi.stubEnv('ARTIFACTS_DIR', artifactsDir);
  vi.stubEnv('DEFECTDOJO_URL', '');
  ({ db, close } = await createTestDb());
  app = Fastify();
  await app.register(jwt, { secret: 'test-secret-for-project-members' });
  await registerProjectRoutes(app, db);
  await registerProjectMemberRoutes(app, db);
  await registerProjectGroupRoutes(app, db);
  await registerScannerSecretRoutes(app, db, KEY);
  await registerScanRoutes(app, db, queue);
  await registerScanArtifactRoutes(app, db);
  await registerEngagementReportRoutes(app, db, KEY);
  await registerUserRoutes(app, db);
  await app.ready();
}, 30_000);
afterAll(async () => {
  await app.close();
  await close();
  await rm(artifactsDir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});
beforeEach(async () => {
  await db.delete(scans);
  await db.delete(projects);
  await db.delete(credentials);
  await db.delete(users);
  who = {
    owner: await addUser('owner'),
    editor: await addUser('editor'),
    viewer: await addUser('viewer'),
    outsider: await addUser('outsider'),
    admin: await addUser('admin', 'admin'),
  };
  const created = await call(who.owner, 'POST', '/api/projects', { name: 'app', repoUrl: REPO });
  project = created.body.project.id;
  for (const role of ['editor', 'viewer'] as const) {
    const res = await call(who.owner, 'POST', `/api/projects/${project}/members`, {
      email: who[role].email.toUpperCase(),
      role,
    });
    expect(res.status).toBe(201);
  }
  const [row] = await db
    .insert(scans)
    .values({ projectId: project, repoUrl: REPO, branch: 'main', status: 'running', createdBy: who.owner.id })
    .returning();
  scan = row!.id;
  await db.insert(scanJobs).values({ scanId: scan, stage: 'test', jobName: 'job', image: 'i' });
  await mkdir(join(artifactsDir, scan, 'logs'), { recursive: true });
  await writeFile(join(artifactsDir, scan, 'logs', 'job.log'), 'hello');
  await writeFile(join(artifactsDir, scan, 'report.json'), '{}');
});

describe('every route by role', () => {
  // Statuses in the order owner, editor, viewer, outsider, admin
  const table: Array<[string, string, () => string, object | undefined, number[]]> = [
    ['read project', 'GET', () => `/api/projects/${project}`, undefined, [200, 200, 200, 404, 200]],
    ['edit project', 'PATCH', () => `/api/projects/${project}`, { name: 'n' }, [200, 200, 403, 404, 200]],
    ['change repository', 'PATCH', () => `/api/projects/${project}`, { repoUrl: 'https://example.com/x/y' }, [200, 403, 403, 404, 200]],
    ['delete project', 'DELETE', () => `/api/projects/${project}`, undefined, [204, 403, 403, 404, 204]],
    ['list members', 'GET', () => `/api/projects/${project}/members`, undefined, [200, 200, 200, 404, 200]],
    ['add member', 'POST', () => `/api/projects/${project}/members`, { email: 'outsider@example.com', role: 'viewer' }, [201, 403, 403, 404, 201]],
    ['change role', 'PATCH', () => memberUrl(who.viewer), { role: 'editor' }, [200, 403, 403, 404, 200]],
    ['remove another member', 'DELETE', () => memberUrl(who.owner), undefined, [409, 403, 403, 404, 409]],
    ['read secrets', 'GET', secretsUrl, undefined, [200, 200, 403, 404, 200]],
    ['select secrets', 'PUT', secretsUrl, { credentialIds: [] }, [200, 200, 403, 404, 200]],
    ['read scan', 'GET', () => `/api/scans/${scan}`, undefined, [200, 200, 200, 404, 200]],
    ['read job log', 'GET', () => `/api/scans/${scan}/jobs/job/logs`, undefined, [200, 200, 200, 404, 200]],
    ['list artifacts', 'GET', () => `/api/scans/${scan}/artifacts`, undefined, [200, 200, 200, 404, 200]],
    ['download artifact', 'GET', () => `/api/scans/${scan}/artifacts/file?path=report.json`, undefined, [200, 200, 200, 404, 200]],
    ['report (no engagement yet)', 'GET', () => `/api/scans/${scan}/engagement-report?format=csv`, undefined, [400, 400, 400, 404, 400]],
    ['cancel scan', 'POST', () => `/api/scans/${scan}/cancel`, undefined, [200, 200, 403, 404, 200]],
    ['resend to DefectDojo', 'POST', () => `/api/scans/${scan}/retry-dojo`, undefined, [202, 202, 403, 404, 202]],
  ];
  const names: Name[] = ['owner', 'editor', 'viewer', 'outsider', 'admin'];
  for (const [label, method, url, payload, expected] of table) {
    names.forEach((name, i) => {
      it(`${label}: ${name} gets ${expected[i]}`, async () => {
        const res = await call(who[name], method, url(), payload);
        expect(res.status, JSON.stringify(res.body)).toBe(expected[i]);
      });
    });
  }

  it('starts scans for owners, editors and admins only', async () => {
    const statuses = [];
    for (const name of names) {
      const res = await call(who[name], 'POST', '/api/scans', {
        repoUrl: REPO,
        branch: 'main',
        projectId: project,
      });
      statuses.push(res.status);
    }
    expect(statuses).toEqual([201, 201, 403, 400, 201]);
  });
});

describe('lists', () => {
  it('shows members the project, its role and scans of everyone; admins see all', async () => {
    for (const [name, role] of [['owner', 'owner'], ['editor', 'editor'], ['viewer', 'viewer'], ['admin', 'owner']] as const) {
      const { body } = await call(who[name], 'GET', '/api/projects');
      expect(body.projects).toMatchObject([{ id: project, role, isMember: name !== 'admin', scanCount: 1 }]);
      expect((await call(who[name], 'GET', '/api/scans')).body.scans).toHaveLength(1);
    }
    expect((await call(who.outsider, 'GET', '/api/projects')).body.projects).toEqual([]);
    expect((await call(who.outsider, 'GET', '/api/scans')).body.scans).toEqual([]);
  });

  it('keeps groups personal, also for viewers', async () => {
    const mine = (await call(who.owner, 'POST', '/api/project-groups', { name: 'Mine' })).body.group.id;
    const theirs = (await call(who.viewer, 'POST', '/api/project-groups', { name: 'Theirs' })).body.group.id;
    const url = `/api/projects/${project}`;
    expect((await call(who.owner, 'PATCH', url, { groupId: mine })).status).toBe(200);
    expect((await call(who.viewer, 'PATCH', url, { groupId: theirs })).status).toBe(200);
    expect((await call(who.viewer, 'PATCH', url, { groupId: mine })).status).toBe(400);
    expect((await call(who.admin, 'PATCH', url, { groupId: null })).status).toBe(200);

    expect((await call(who.owner, 'GET', url)).body.project).toMatchObject({ groupId: mine, groupName: 'Mine' });
    expect((await call(who.viewer, 'GET', url)).body.project).toMatchObject({ groupId: theirs, groupName: 'Theirs' });
    expect((await call(who.editor, 'GET', url)).body.project).toMatchObject({ groupId: null, groupName: null });
    expect((await call(who.viewer, 'GET', '/api/project-groups')).body).toMatchObject({
      groups: [{ id: theirs, projectCount: 1 }],
      ungroupedCount: 0,
    });
    expect((await call(who.viewer, 'GET', `/api/projects?groupId=${theirs}`)).body.projects).toHaveLength(1);

    expect((await call(who.viewer, 'DELETE', `/api/project-groups/${theirs}`)).status).toBe(204);
    expect((await call(who.viewer, 'GET', url)).body.project.groupId).toBeNull();
    expect((await call(who.owner, 'GET', url)).body.project.groupId).toBe(mine);
  });

  it('tells the page what the viewer may do and whose scan it is', async () => {
    const viewer = async (actor: Actor) => (await call(actor, 'GET', `/api/scans/${scan}`)).body.viewer;
    expect(await viewer(who.owner)).toEqual({ role: 'owner', startedByViewer: true });
    expect(await viewer(who.viewer)).toEqual({ role: 'viewer', startedByViewer: false });
  });

  it('attaches a scan without projectId to the shared project, but not for a viewer', async () => {
    const start = async (actor: Actor) =>
      (await call(actor, 'POST', '/api/scans', { repoUrl: `${REPO}.git`, branch: 'main' })).body.scan.projectId;
    expect(await start(who.editor)).toBe(project);
    expect(await start(who.viewer)).not.toBe(project);
  });
});

describe('losing access', () => {
  it('takes effect at once, also for scans the removed member started', async () => {
    const own = (await call(who.editor, 'POST', '/api/scans', { repoUrl: REPO, branch: 'main', projectId: project })).body.scan.id;
    expect((await call(who.owner, 'DELETE', memberUrl(who.editor))).status).toBe(204);
    for (const url of [`/api/projects/${project}`, `/api/scans/${scan}`, `/api/scans/${own}`, `/api/scans/${own}/artifacts`]) {
      expect((await call(who.editor, 'GET', url)).status).toBe(404);
    }
    expect((await call(who.editor, 'GET', '/api/scans')).body.scans).toEqual([]);
  });

  it('ends an open live log', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const pending = app.inject({
        method: 'GET',
        url: `/api/scans/${scan}/logs/stream`,
        headers: { authorization: `Bearer ${who.viewer.token}` },
      });
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
      await vi.advanceTimersByTimeAsync(15_000);
      await db.delete(projectMembers).where(eq(projectMembers.userId, who.viewer.id));
      await vi.advanceTimersByTimeAsync(15_000);
      expect((await pending).body).toContain('event: connected');
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets a member leave, but never the last owner', async () => {
    expect((await call(who.viewer, 'DELETE', memberUrl(who.viewer))).status).toBe(204);
    expect((await call(who.owner, 'DELETE', memberUrl(who.owner))).status).toBe(409);
    expect((await call(who.owner, 'PATCH', memberUrl(who.owner), { role: 'viewer' })).status).toBe(409);

    await call(who.owner, 'PATCH', memberUrl(who.editor), { role: 'owner' });
    expect((await call(who.owner, 'DELETE', memberUrl(who.owner))).status).toBe(204);
    // The former creator can start over with the same repository
    expect((await call(who.owner, 'POST', '/api/projects', { repoUrl: REPO })).status).toBe(201);
  });

  it('answers clearly for unknown emails and people who are already members', async () => {
    const url = `/api/projects/${project}/members`;
    expect((await call(who.owner, 'POST', url, { email: 'no@example.com', role: 'viewer' })).status).toBe(404);
    expect((await call(who.owner, 'POST', url, { email: who.editor.email, role: 'owner' })).status).toBe(409);
    expect((await call(who.owner, 'POST', url, { email: who.editor.email, role: 'root' })).status).toBe(400);
  });
});

describe('lifecycle', () => {
  it('refuses a repository the creator already has in another project', async () => {
    const taken = 'https://example.com/creator/other';
    expect((await call(who.owner, 'POST', '/api/projects', { repoUrl: taken })).status).toBe(201);
    const changed = await call(who.admin, 'PATCH', `/api/projects/${project}`, { repoUrl: taken });
    expect(changed.status).toBe(409);
  });

  it('keeps the project for co-owners when an owner account is deleted', async () => {
    await call(who.owner, 'PATCH', memberUrl(who.editor), { role: 'owner' });
    expect((await call(who.admin, 'DELETE', `/api/users/${who.owner.id}`)).status).toBe(204);
    expect((await call(who.editor, 'GET', `/api/projects/${project}`)).body.scans).toHaveLength(1);
    expect((await call(who.editor, 'DELETE', `/api/projects/${project}`)).status).toBe(204);
  });

  it('lets an admin appoint an owner when none is left', async () => {
    await call(who.admin, 'DELETE', `/api/users/${who.owner.id}`);
    expect((await call(who.viewer, 'GET', `/api/projects/${project}`)).status).toBe(200);
    expect((await call(who.admin, 'PATCH', memberUrl(who.editor), { role: 'owner' })).status).toBe(200);
    expect((await call(who.editor, 'DELETE', memberUrl(who.viewer))).status).toBe(204);
  });

  it('does not bring a deleted project back for anyone', async () => {
    await call(who.owner, 'DELETE', `/api/projects/${project}`);
    for (const actor of Object.values(who)) {
      expect((await call(actor, 'GET', '/api/projects')).body.projects).toEqual([]);
    }
    expect(await db.select().from(projectMembers)).toEqual([]);
    expect((await call(who.owner, 'GET', '/api/scans')).body.scans).toHaveLength(1);
    expect((await call(who.editor, 'GET', '/api/scans')).body.scans).toEqual([]);
  });

  it('counts owned projects and those that would be left without an owner', async () => {
    const stats = async () =>
      (await call(who.admin, 'GET', '/api/users')).body.users.find((u: { id: string }) => u.id === who.owner.id);
    expect(await stats()).toMatchObject({ projectCount: 1, soleOwnerCount: 1 });
    await call(who.owner, 'PATCH', memberUrl(who.editor), { role: 'owner' });
    expect(await stats()).toMatchObject({ projectCount: 1, soleOwnerCount: 0 });
  });
});

describe('secrets of a shared project', () => {
  it("keeps other members' selections when one member saves theirs", async () => {
    const a = await addSecret(who.owner, 'A', { SONAR_TOKEN: '1' });
    const b = await addSecret(who.editor, 'B', { SONAR_TOKEN: '2' });
    await call(who.owner, 'PUT', secretsUrl(), { credentialIds: [a] });
    expect((await call(who.editor, 'PUT', secretsUrl(), { credentialIds: [b] })).status).toBe(200);
    expect(await bindings()).toEqual([a, b].sort());
    expect((await call(who.editor, 'GET', secretsUrl())).body.secrets.map((s: { id: string }) => s.id)).toEqual([b]);
    await call(who.editor, 'PUT', secretsUrl(), { credentialIds: [] });
    expect(await bindings()).toEqual([a]);
  });

  it('drops the selection of a member who can no longer scan, but not a secret others still use', async () => {
    const own = await addSecret(who.editor, 'Own', { A: '1' });
    const shared = await addSecret(who.admin, 'Shared', { B: '2' });
    await db.insert(credentialShares).values(
      [who.editor, who.owner].map((u) => ({ credentialId: shared, userId: u.id })),
    );
    await call(who.editor, 'PUT', secretsUrl(), { credentialIds: [own, shared] });
    await call(who.owner, 'PATCH', memberUrl(who.editor), { role: 'viewer' });
    expect(await bindings()).toEqual([shared]);

    await call(who.admin, 'PUT', `/api/credentials/${shared}/shares`, { userIds: [who.owner.id] });
    expect(await bindings()).toEqual([shared]);
    await call(who.admin, 'PUT', `/api/credentials/${shared}/shares`, { userIds: [] });
    expect(await bindings()).toEqual([]);
  });

  it("does not let an editor use the owner's default credential or lose it by saving the form", async () => {
    const [pat] = await db
      .insert(credentials)
      .values({ name: 'PAT', type: 'git_pat', encryptedPayload: 'x', createdBy: who.owner.id })
      .returning();
    const url = `/api/projects/${project}`;
    await call(who.owner, 'PATCH', url, { defaultCredentialId: pat!.id });
    const saved = await call(who.editor, 'PATCH', url, { name: 'x', repoUrl: REPO, defaultCredentialId: pat!.id });
    expect(saved.status).toBe(200);
    expect(saved.body.project.defaultCredentialId).toBe(pat!.id);
    const start = await call(who.editor, 'POST', '/api/scans', {
      repoUrl: REPO, branch: 'main', projectId: project, credentialId: pat!.id,
    });
    expect(start.status).toBe(404);
  });

  it("detaches a co-owner's credential and secrets when another owner changes the repository", async () => {
    const [pat] = await db
      .insert(credentials)
      .values({ name: 'PAT', type: 'git_pat', encryptedPayload: 'x', createdBy: who.owner.id })
      .returning();
    const secret = await addSecret(who.owner, 'A', { A: '1' });
    const kept = await addSecret(who.editor, 'B', { B: '1' });
    await call(who.owner, 'PATCH', `/api/projects/${project}`, { defaultCredentialId: pat!.id });
    await call(who.owner, 'PUT', secretsUrl(), { credentialIds: [secret] });
    await call(who.editor, 'PUT', secretsUrl(), { credentialIds: [kept] });
    await call(who.owner, 'PATCH', memberUrl(who.editor), { role: 'owner' });
    const res = await call(who.editor, 'PATCH', `/api/projects/${project}`, {
      repoUrl: 'https://example.com/other/repo',
      defaultCredentialId: pat!.id,
    });
    expect(res.body.project.defaultCredentialId).toBeNull();
    expect(await bindings()).toEqual([kept]);
  });
});
