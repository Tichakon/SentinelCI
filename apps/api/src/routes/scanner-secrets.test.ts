import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import {
  credentials,
  credentialShares,
  encryptSecret,
  projectMembers,
  projects,
  projectScannerSecrets,
  systemPolicies,
  users,
  type CredentialType,
  type Database,
} from '@scanner/db';
import { createTestDb } from '@scanner/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bindExistingSecrets } from '../services/bind-existing-secrets.js';
import { registerCredentialRoutes } from './credentials.js';
import { registerProjectRoutes } from './projects.js';
import { registerScannerSecretRoutes } from './scanner-secrets.js';
import { registerUserRoutes } from './users.js';

const KEY = 'ab'.repeat(32);
let db: Database;
let close: () => Promise<void>;
let app: FastifyInstance;
type Actor = { id: string; token: string };
let admin: Actor;
let alice: Actor;
let bob: Actor;

async function addUser(name: string, role: 'admin' | 'member'): Promise<Actor> {
  const email = `${name}@example.com`;
  const [row] = await db.insert(users).values({ email, passwordHash: 'x', role }).returning();
  return { id: row!.id, token: app.jwt.sign({ id: row!.id, email, role }) };
}

async function addProject(owner: Actor, name = 'p') {
  const [row] = await db
    .insert(projects)
    .values({ name, repoUrl: `https://example.com/${name}`, createdBy: owner.id })
    .returning();
  await db.insert(projectMembers).values({ projectId: row!.id, userId: owner.id, role: 'owner' });
  return row!.id;
}

async function addSecret(owner: Actor, name: string, env: object, type: CredentialType = 'scanner_secret') {
  const [row] = await db
    .insert(credentials)
    .values({ name, type, encryptedPayload: encryptSecret(JSON.stringify(env), KEY), createdBy: owner.id })
    .returning();
  return row!.id;
}

async function call(actor: Actor, method: 'GET' | 'PUT' | 'DELETE', url: string, payload?: object) {
  const res = await app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${actor.token}` },
    ...(payload ? { payload } : {}),
  });
  return { status: res.statusCode, body: res.body ? res.json() : null, raw: res.body };
}
const list = (actor: Actor, projectId: string) =>
  call(actor, 'GET', `/api/projects/${projectId}/scanner-secrets`);
const bind = (actor: Actor, projectId: string, ...credentialIds: string[]) =>
  call(actor, 'PUT', `/api/projects/${projectId}/scanner-secrets`, { credentialIds });
const share = (actor: Actor, credentialId: string, ...userIds: string[]) =>
  call(actor, 'PUT', `/api/credentials/${credentialId}/shares`, { userIds });
const bindings = () => db.select().from(projectScannerSecrets);

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  app = Fastify();
  await app.register(jwt, { secret: 'test-secret-for-scanner-secrets' });
  await registerScannerSecretRoutes(app, db, KEY);
  await registerCredentialRoutes(app, db, KEY);
  await registerProjectRoutes(app, db);
  await registerUserRoutes(app, db);
  await app.ready();
}, 30_000);
afterAll(async () => {
  await app.close();
  await close();
});
beforeEach(async () => {
  await db.delete(systemPolicies);
  await db.delete(credentials);
  await db.delete(users);
  admin = await addUser('admin', 'admin');
  alice = await addUser('alice', 'member');
  bob = await addUser('bob', 'member');
});

describe('project scanner secrets', () => {
  it('lists own secrets with key names only and saves the selection', async () => {
    const project = await addProject(alice);
    const sonar = await addSecret(alice, 'Sonar', { SONAR_TOKEN: 'very-secret' });
    await addSecret(alice, 'PAT', { token: 'git' }, 'git_pat');
    await addSecret(bob, 'Of Bob', { X: 'bob-secret' });

    const before = await list(alice, project);
    expect(before.body.secrets).toEqual([
      { id: sonar, name: 'Sonar', keys: ['SONAR_TOKEN'], shared: false, selected: false },
    ]);
    expect(before.raw).not.toContain('very-secret');

    expect((await bind(alice, project, sonar)).status).toBe(200);
    expect((await list(alice, project)).body.secrets[0].selected).toBe(true);
    expect((await bind(alice, project)).status).toBe(200);
    expect(await bindings()).toEqual([]);
  });

  it("hides other users' projects; an admin gets in but is offered only their own secrets", async () => {
    const project = await addProject(alice);
    await addSecret(alice, 'Of Alice', { A: '1' });
    expect((await list(bob, project)).status).toBe(404);
    expect((await bind(bob, project)).status).toBe(404);
    expect((await list(admin, project)).body.secrets).toEqual([]);
  });

  it('rejects secrets the user may not use and keeps the previous selection', async () => {
    const project = await addProject(alice);
    const own = await addSecret(alice, 'Own', { A: '1' });
    await bind(alice, project, own);
    const ofBob = await addSecret(bob, 'Of Bob', { B: '2' });
    const pat = await addSecret(alice, 'PAT', { token: 'git' }, 'git_pat');
    const dojo = await addSecret(alice, 'Dojo', { D: '3' });
    await db.insert(systemPolicies).values({ key: 'default', defectdojoConfig: { credentialId: dojo } });

    for (const id of [ofBob, pat, dojo]) {
      expect((await bind(alice, project, own, id)).status).toBe(404);
    }
    expect((await list(alice, project)).body.secrets.map((s: { id: string }) => s.id)).toEqual([own]);
    expect((await bindings()).map((b) => b.credentialId)).toEqual([own]);
  });

  it('refuses two secrets that set the same variable', async () => {
    const project = await addProject(alice);
    const one = await addSecret(alice, 'Sonar 1', { SONAR_TOKEN: 'v1', URL: 'u' });
    const two = await addSecret(alice, 'Sonar 2', { SONAR_TOKEN: 'v2' });
    const res = await bind(alice, project, one, two);
    expect(res.status).toBe(409);
    expect(res.body.conflicts).toEqual([
      { key: 'SONAR_TOKEN', names: expect.arrayContaining(['Sonar 1', 'Sonar 2']) },
    ]);
    expect(res.raw).not.toMatch(/v1|v2/);
    expect(await bindings()).toEqual([]);
  });
});

describe('sharing scanner secrets', () => {
  it('lets a chosen member use it without exposing the credential itself', async () => {
    const secret = await addSecret(admin, 'Team Sonar', { SONAR_TOKEN: 'team' });
    const ofAlice = await addProject(alice);
    const ofBob = await addProject(bob);
    expect((await share(admin, secret, alice.id)).status).toBe(200);

    expect((await list(alice, ofAlice)).body.secrets).toEqual([
      { id: secret, name: 'Team Sonar', keys: ['SONAR_TOKEN'], shared: true, selected: false },
    ]);
    expect((await bind(alice, ofAlice, secret)).status).toBe(200);
    expect((await list(bob, ofBob)).body.secrets).toEqual([]);
    expect((await bind(bob, ofBob, secret)).status).toBe(404);
    expect((await call(alice, 'GET', '/api/credentials')).body.credentials).toEqual([]);
    expect((await call(alice, 'DELETE', `/api/credentials/${secret}`)).status).toBe(404);
  });

  it('removes the selection of a member who loses access, and of nobody else', async () => {
    const secret = await addSecret(admin, 'Team', { T: 'v' });
    await share(admin, secret, alice.id, bob.id);
    const [ofAlice, ofBob, ofAdmin] = [await addProject(alice), await addProject(bob), await addProject(admin)];
    await bind(alice, ofAlice, secret);
    await bind(bob, ofBob, secret);
    await bind(admin, ofAdmin, secret);

    expect((await share(admin, secret, bob.id)).status).toBe(200);
    expect((await bindings()).map((b) => b.projectId).sort()).toEqual([ofBob, ofAdmin].sort());
    const { body } = await call(admin, 'GET', `/api/credentials/${secret}/shares`);
    expect(body.members).toEqual([
      { id: alice.id, email: 'alice@example.com', shared: false },
      { id: bob.id, email: 'bob@example.com', shared: true },
    ]);
  });

  it('is limited to an admin sharing their own scanner secret with existing members', async () => {
    const ofAlice = await addSecret(alice, 'Of Alice', { A: '1' });
    const pat = await addSecret(admin, 'PAT', { token: 'g' }, 'git_pat');
    const own = await addSecret(admin, 'Own', { B: '2' });
    expect((await share(alice, ofAlice, bob.id)).status).toBe(403);
    expect((await call(alice, 'GET', `/api/credentials/${ofAlice}/shares`)).status).toBe(403);
    expect((await share(admin, ofAlice, bob.id)).status).toBe(404);
    expect((await share(admin, pat, bob.id)).status).toBe(404);
    expect((await share(admin, own, admin.id)).status).toBe(400);
    expect((await share(admin, own, '00000000-0000-4000-8000-000000000000')).status).toBe(400);
    expect(await db.select().from(credentialShares)).toEqual([]);
  });
});

describe('lifecycle', () => {
  it('leaves no binding or share behind after a project, credential or user is deleted', async () => {
    const secret = await addSecret(admin, 'Team', { T: 'v' });
    await share(admin, secret, alice.id, bob.id);
    const [p1, p2, p3] = [await addProject(alice), await addProject(alice, 'p2'), await addProject(bob)];
    await bind(alice, p1, secret);
    await bind(alice, p2, secret);
    await bind(bob, p3, secret);
    const usage = (await call(admin, 'GET', '/api/credentials')).body.credentials[0].usage.items;
    expect(usage.map((u: { kind: string }) => u.kind).sort()).toEqual([
      'project', 'project', 'project', 'share', 'share',
    ]);

    expect((await call(alice, 'DELETE', `/api/projects/${p1}`)).status).toBe(204);
    expect(await bindings()).toHaveLength(2);
    expect((await call(admin, 'DELETE', `/api/users/${bob.id}`)).status).toBe(204);
    expect((await bindings()).map((b) => b.projectId)).toEqual([p2]);
    expect(await db.select().from(credentialShares)).toHaveLength(1);

    expect((await call(admin, 'DELETE', `/api/credentials/${secret}`)).status).toBe(204);
    expect(await bindings()).toEqual([]);
    expect(await db.select().from(credentialShares)).toEqual([]);
    expect((await list(alice, p2)).body.secrets).toEqual([]);
    expect((await call(alice, 'GET', `/api/projects/${p2}`)).status).toBe(200);
  });

  it('offers a shared secret to nobody once its owner is deleted', async () => {
    const admin2 = await addUser('admin2', 'admin');
    const secret = await addSecret(admin2, 'Team', { T: 'v' });
    await share(admin2, secret, alice.id);
    const project = await addProject(alice);
    await call(admin, 'DELETE', `/api/users/${admin2.id}`);
    expect((await list(alice, project)).body.secrets).toEqual([]);
    expect((await bind(alice, project, secret)).status).toBe(404);
  });
});

describe('bindExistingSecrets', () => {
  it("binds each owner's secrets to their projects once, without the DefectDojo token", async () => {
    const sonar = await addSecret(admin, 'Sonar', { S: '1' });
    const dojo = await addSecret(admin, 'Dojo', { D: '2' });
    await db.insert(systemPolicies).values({ key: 'default', defectdojoConfig: { credentialId: dojo } });
    const ofAdmin = await addProject(admin);
    await addProject(alice);

    expect(await bindExistingSecrets(db)).toEqual({ status: 'done', bound: 1 });
    expect(await bindings()).toMatchObject([{ projectId: ofAdmin, credentialId: sonar }]);

    await addProject(admin, 'later');
    expect(await bindExistingSecrets(db)).toEqual({ status: 'skipped', bound: 0 });
    expect(await bindings()).toHaveLength(1);
  });
});
