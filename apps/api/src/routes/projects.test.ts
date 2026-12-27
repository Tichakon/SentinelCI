import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import { credentials, projectMembers, projects, scans, users, type Database } from '@scanner/db';
import { createTestDb } from '@scanner/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureProjectForRepo } from '../services/project-resolver.js';
import { registerProjectRoutes } from './projects.js';

const REPO = 'https://github.com/example/my-security-app';
const MISSING_PROJECT_ID = '11111111-2222-4333-8444-555555555599';
let db: Database;
let close: () => Promise<void>;
let app: FastifyInstance;
let adminToken: string;
let memberToken: string;
let memberId: string;
let adminCredential: string;

async function addUser(name: string, role: 'admin' | 'member') {
  const email = `${name}@example.com`;
  const [row] = await db.insert(users).values({ email, passwordHash: 'x', role }).returning();
  return { id: row!.id, token: app.jwt.sign({ id: row!.id, email, role }) };
}
const call = (token: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
const createProject = async (token: string) =>
  (await call(token, 'POST', '/api/projects', { repoUrl: REPO })).json().project.id as string;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  app = Fastify();
  await app.register(jwt, { secret: 'test-secret-for-projects' });
  await registerProjectRoutes(app, db);
  await app.ready();
}, 30_000);
afterAll(async () => {
  await app.close();
  await close();
});
beforeEach(async () => {
  for (const table of [scans, projects, credentials, users]) {
    await db.delete(table);
  }
  const admin = await addUser('admin', 'admin');
  const member = await addUser('member', 'member');
  adminToken = admin.token;
  memberToken = member.token;
  memberId = member.id;
  const [cred] = await db
    .insert(credentials)
    .values({ name: 'Secret Admin PAT', type: 'git_pat', encryptedPayload: 'x', createdBy: admin.id })
    .returning();
  adminCredential = cred!.id;
});

describe('project routes', () => {
  it('does not resurrect a deleted project that has historical scans when listing projects', async () => {
    const id = await createProject(memberToken);
    await db
      .insert(scans)
      .values({ projectId: id, repoUrl: REPO, branch: 'main', status: 'completed', createdBy: memberId });

    expect((await call(memberToken, 'DELETE', `/api/projects/${id}`)).statusCode).toBe(204);
    for (const token of [memberToken, adminToken]) {
      const res = await call(token, 'GET', '/api/projects');
      expect(res.statusCode).toBe(200);
      expect(res.json().projects).toEqual([]);
    }
    expect(await db.select().from(projects)).toEqual([]);
    expect(await db.select().from(projectMembers)).toEqual([]);
    expect(await db.select().from(scans)).toMatchObject([{ projectId: null }]);
  });

  it('answers 404 for a missing project and 400 for an invalid ID', async () => {
    expect((await call(adminToken, 'DELETE', `/api/projects/${MISSING_PROJECT_ID}`)).statusCode).toBe(404);
    expect((await call(adminToken, 'DELETE', '/api/projects/not-a-uuid')).statusCode).toBe(400);
  });

  it('refuses the same repository twice', async () => {
    await createProject(memberToken);
    const again = await call(memberToken, 'POST', '/api/projects', { repoUrl: `${REPO}.git` });
    expect(again.statusCode).toBe(409);
    const bulk = await call(memberToken, 'POST', '/api/projects/bulk-import', { repos: [{ repoUrl: REPO }] });
    expect(bulk.json()).toMatchObject({ created: [], skipped: [{ reason: 'already_exists' }] });
  });

  it('gives every new project its own DefectDojo and SonarQube identity', async () => {
    const other = await addUser('other', 'member');
    await createProject(memberToken);
    await createProject(other.token);
    await call(memberToken, 'POST', '/api/projects/bulk-import', {
      repos: [
        { repoUrl: 'https://github.com/a/api', name: 'ระบบจ่ายเงิน' },
        { repoUrl: 'https://github.com/b/api', name: 'ระบบคลังสินค้า' },
      ],
    });
    await ensureProjectForRepo(db, memberId, { repoUrl: 'https://github.com/c/api', branch: 'main', credentialId: null });
    const rows = await db.select().from(projects);
    expect(rows).toHaveLength(5);
    expect(rows.every((r) => r.defectdojoProductName && r.sonarProjectSlug)).toBe(true);
    expect(new Set(rows.map((r) => r.defectdojoProductName)).size).toBe(5);
    expect(new Set(rows.map((r) => r.sonarProjectSlug)).size).toBe(5);
  });

  it('keeps the identity on rename and protocol change, and replaces it for another repository', async () => {
    const id = await createProject(memberToken);
    const identity = async () => {
      const [row] = await db.select().from(projects).where(eq(projects.id, id));
      return [row!.defectdojoProductName, row!.sonarProjectSlug];
    };
    const before = await identity();
    const patch = async (body: object) =>
      expect((await call(memberToken, 'PATCH', `/api/projects/${id}`, body)).statusCode).toBe(200);
    await patch({ name: 'renamed' });
    await patch({ repoUrl: REPO.replace('https://', 'ssh://git@') });
    await call(memberToken, 'POST', '/api/projects', { name: 'renamed', repoUrl: 'https://github.com/x/y' });
    await call(memberToken, 'GET', '/api/projects');
    expect(await identity()).toEqual(before);

    await patch({ repoUrl: 'https://github.com/example/another' });
    const after = await identity();
    expect(after[0]).toMatch(/^renamed \(github\.com\/example\/another\) #/);
    expect(after[1]).not.toBe(before[1]);
  });

  it('starts a new identity when a deleted project is created again', async () => {
    const id = await createProject(memberToken);
    const [before] = await db.select().from(projects);
    await call(memberToken, 'DELETE', `/api/projects/${id}`);
    await createProject(memberToken);
    const [after] = await db.select().from(projects);
    expect(after!.defectdojoProductName).not.toBe(before!.defectdojoProductName);
    expect(after!.sonarProjectSlug).not.toBe(before!.sonarProjectSlug);
  });

  it('blocks member from attaching another user credential on create, update, or bulk-import', async () => {
    const create = await call(memberToken, 'POST', '/api/projects', {
      repoUrl: REPO,
      defaultCredentialId: adminCredential,
    });
    expect(create.statusCode).toBe(404);
    const bulk = await call(memberToken, 'POST', '/api/projects/bulk-import', {
      repos: [{ repoUrl: REPO }],
      credentialId: adminCredential,
    });
    expect(bulk.statusCode).toBe(404);
    const embedded = await call(memberToken, 'POST', '/api/projects', {
      repoUrl: 'https://user:secret@github.com/acme/new-app.git',
    });
    expect(embedded.statusCode).toBe(400);
    expect(await db.select().from(projects)).toEqual([]);

    const id = await createProject(memberToken);
    const patch = await call(memberToken, 'PATCH', `/api/projects/${id}`, {
      defaultCredentialId: adminCredential,
    });
    expect(patch.statusCode).toBe(404);
  });
});
