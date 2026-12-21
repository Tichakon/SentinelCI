import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import {
  credentials,
  projectGroups,
  projects,
  scans,
  templates,
  type Database,
} from '@scanner/db';
import { describe, expect, it, vi } from 'vitest';
import { registerProjectRoutes } from './projects.js';

const USER_ID = '00000000-0000-4000-8000-000000000001';
const OTHER_USER_ID = '00000000-0000-4000-8000-000000000002';
const PROJECT_ID = '11111111-2222-4333-8444-555555555501';
const MISSING_PROJECT_ID = '11111111-2222-4333-8444-555555555599';
const SCAN_ID = '22222222-2222-4333-8444-555555555501';
const OTHER_CRED_ID = '33333333-2222-4333-8444-555555555501';

interface ProjectRow {
  id: string;
  name: string;
  repoUrl: string;
  defaultBranch: string;
  defaultTemplateId: string | null;
  defaultCredentialId: string | null;
  groupId: string | null;
  ignorePaths: string[] | null;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface ScanRow {
  id: string;
  projectId: string | null;
  repoUrl: string;
  branch: string;
  credentialId: string | null;
  status: string;
  summaryCountsJson: unknown;
  createdBy: string | null;
  createdAt: Date;
}

interface FakeStore {
  projects: ProjectRow[];
  scans: ScanRow[];
  templates: Array<{ id: string; name: string }>;
  credentials: Array<{ id: string; name: string; createdBy: string | null }>;
  projectGroups: Array<{ id: string; name: string; color: string | null }>;
}

function createFakeDb(store: FakeStore) {
  let insertCounter = 0;

  const getList = (table: unknown) => {
    if (table === projects) return store.projects;
    if (table === scans) return store.scans;
    if (table === templates) return store.templates;
    if (table === credentials) return store.credentials;
    if (table === projectGroups) return store.projectGroups;
    return [];
  };

  const makeSelectChain = (table: unknown) => {
    const getRows = () => [...getList(table)];
    const promise = Promise.resolve().then(() => getRows());
    return Object.assign(promise, {
      where: (_cond: unknown) => {
        const wherePromise = Promise.resolve().then(() => getRows());
        return Object.assign(wherePromise, {
          orderBy: (_ord: unknown) => Promise.resolve(getRows()),
          limit: (n: number) => Promise.resolve(getRows().slice(0, n)),
        });
      },
      orderBy: (_ord: unknown) => Promise.resolve(getRows()),
      limit: (n: number) => Promise.resolve(getRows().slice(0, n)),
    });
  };

  const insertSpy = vi.fn((table: unknown) => ({
    values: (val: Record<string, unknown>) => {
      const execInsert = () => {
        if (table === projects) {
          insertCounter += 1;
          const row: ProjectRow = {
            id: `99999999-2222-4333-8444-55555555550${insertCounter}`,
            name: String(val.name ?? 'resurrected'),
            repoUrl: String(val.repoUrl ?? ''),
            defaultBranch: String(val.defaultBranch ?? 'main'),
            defaultTemplateId: (val.defaultTemplateId as string | null) ?? null,
            defaultCredentialId: (val.defaultCredentialId as string | null) ?? null,
            groupId: (val.groupId as string | null) ?? null,
            ignorePaths: (val.ignorePaths as string[] | null) ?? null,
            createdBy: (val.createdBy as string | null) ?? null,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          store.projects.push(row);
          return [row];
        }
        return [];
      };
      return {
        onConflictDoNothing: () => ({
          returning: async () => execInsert(),
        }),
        returning: async () => execInsert(),
      };
    },
  }));

  const updateSpy = vi.fn((table: unknown) => ({
    set: (values: Record<string, unknown>) => ({
      where: (_cond: unknown) => {
        if (table === scans && 'projectId' in values) {
          store.scans = store.scans.map((s) => ({
            ...s,
            projectId: (values.projectId as string | null) ?? null,
          }));
        }
        return Promise.resolve([]);
      },
    }),
  }));

  const db = {
    select: () => ({
      from: (table: unknown) => makeSelectChain(table),
    }),
    insert: insertSpy,
    update: updateSpy,
    delete: (table: unknown) => ({
      where: (_cond: unknown) => {
        if (table === projects) {
          const removedIds = new Set(store.projects.map((p) => p.id));
          store.projects = [];
          // Simulate FK ON DELETE SET NULL on scans.project_id
          store.scans = store.scans.map((s) =>
            s.projectId && removedIds.has(s.projectId) ? { ...s, projectId: null } : s,
          );
        }
        return Promise.resolve();
      },
    }),
  } as unknown as Database;

  return { db, insertSpy, updateSpy };
}

async function buildApp(store: FakeStore) {
  const app: FastifyInstance = Fastify();
  await app.register(jwt, { secret: 'test-secret-for-projects' });
  const fake = createFakeDb(store);
  await registerProjectRoutes(app, fake.db);
  await app.ready();
  const token = app.jwt.sign({
    id: USER_ID,
    email: 'tester@example.com',
    role: 'admin',
  });
  const memberToken = app.jwt.sign({
    id: USER_ID,
    email: 'member@example.com',
    role: 'member',
  });
  return { app, token, memberToken, insertSpy: fake.insertSpy, updateSpy: fake.updateSpy };
}

function makeStoreWithProjectAndScan(): FakeStore {
  const now = new Date();
  return {
    projects: [
      {
        id: PROJECT_ID,
        name: 'My Security App',
        repoUrl: 'https://github.com/example/my-security-app',
        defaultBranch: 'main',
        defaultTemplateId: null,
        defaultCredentialId: null,
        groupId: null,
        ignorePaths: null,
        createdBy: USER_ID,
        createdAt: now,
        updatedAt: now,
      },
    ],
    scans: [
      {
        id: SCAN_ID,
        projectId: PROJECT_ID,
        repoUrl: 'https://github.com/example/my-security-app',
        branch: 'main',
        credentialId: null,
        status: 'completed',
        summaryCountsJson: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
        createdBy: USER_ID,
        createdAt: now,
      },
    ],
    templates: [],
    credentials: [],
    projectGroups: [],
  };
}

describe('project routes', () => {
  it('does not resurrect a deleted project that has historical scans when listing projects', async () => {
    const store = makeStoreWithProjectAndScan();
    const { app, token, insertSpy, updateSpy } = await buildApp(store);
    try {
      const deleteRes = await app.inject({
        method: 'DELETE',
        url: `/api/projects/${PROJECT_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(deleteRes.statusCode).toBe(204);
      expect(store.projects).toHaveLength(0);
      expect(store.scans).toHaveLength(1);
      expect(store.scans[0].projectId).toBeNull();

      const listRes = await app.inject({
        method: 'GET',
        url: '/api/projects',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(listRes.statusCode).toBe(200);
      expect(listRes.json().projects).toEqual([]);
      expect(store.projects).toHaveLength(0);
      expect(store.scans).toHaveLength(1);
      expect(store.scans[0].projectId).toBeNull();
      expect(insertSpy).not.toHaveBeenCalled();
      expect(updateSpy).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('returns 404 when deleting a non-existent project', async () => {
    const store: FakeStore = {
      projects: [],
      scans: [],
      templates: [],
      credentials: [],
      projectGroups: [],
    };
    const { app, token } = await buildApp(store);
    try {
      const res = await app.inject({
        method: 'DELETE',
        url: `/api/projects/${MISSING_PROJECT_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('returns 400 when deleting with an invalid project ID', async () => {
    const store = makeStoreWithProjectAndScan();
    const { app, token } = await buildApp(store);
    try {
      const res = await app.inject({
        method: 'DELETE',
        url: '/api/projects/not-a-uuid',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('blocks member from attaching another user credential on create, update, or bulk-import', async () => {
    const store = makeStoreWithProjectAndScan();
    store.projects = [];
    store.credentials = [
      { id: OTHER_CRED_ID, name: 'Secret Admin PAT', createdBy: OTHER_USER_ID },
    ];
    const { app, memberToken } = await buildApp(store);
    try {
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/projects',
        headers: { authorization: `Bearer ${memberToken}` },
        payload: {
          repoUrl: 'https://github.com/acme/new-app.git',
          defaultCredentialId: OTHER_CRED_ID,
        },
      });
      expect([403, 404]).toContain(createRes.statusCode);

      const bulkRes = await app.inject({
        method: 'POST',
        url: '/api/projects/bulk-import',
        headers: { authorization: `Bearer ${memberToken}` },
        payload: {
          repos: [{ repoUrl: 'https://github.com/acme/new-app.git' }],
          credentialId: OTHER_CRED_ID,
        },
      });
      expect([403, 404]).toContain(bulkRes.statusCode);

      const embeddedRes = await app.inject({
        method: 'POST',
        url: '/api/projects',
        headers: { authorization: `Bearer ${memberToken}` },
        payload: {
          repoUrl: 'https://user:secret@github.com/acme/new-app.git',
        },
      });
      expect(embeddedRes.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('blocks member from attaching another user credential on PATCH /api/projects/:id', async () => {
    const store = makeStoreWithProjectAndScan();
    store.credentials = [
      { id: OTHER_CRED_ID, name: 'Secret Admin PAT', createdBy: OTHER_USER_ID },
    ];
    const { app, memberToken } = await buildApp(store);
    try {
      const patchRes = await app.inject({
        method: 'PATCH',
        url: `/api/projects/${PROJECT_ID}`,
        headers: { authorization: `Bearer ${memberToken}` },
        payload: {
          defaultCredentialId: OTHER_CRED_ID,
        },
      });
      expect([403, 404]).toContain(patchRes.statusCode);
    } finally {
      await app.close();
    }
  });
});
