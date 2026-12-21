import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import { templates, templateSources, type Database } from '@scanner/db';
import { describe, expect, it } from 'vitest';
import { registerTemplateRoutes } from './templates.js';

const SOURCE_ID = '11111111-2222-4333-8444-555555555551';
const TEMPLATE_ID = '11111111-2222-4333-8444-555555555552';
const MISSING_ID = '11111111-2222-4333-8444-555555555599';

interface FakeStore {
  sources: Array<{
    id: string;
    name: string;
    gitUrl: string;
    branch: string;
    credentialId: string | null;
    lastCommitSha: string | null;
    lastSyncedAt: Date | null;
    createdAt: Date;
  }>;
  templates: Array<{
    id: string;
    sourceId: string | null;
    folderPath: string;
    name: string;
    yamlContent: string;
    commitSha: string | null;
    updatedAt: Date;
  }>;
}

function createFakeDb(store: FakeStore): Database {
  const getList = (table: unknown) => {
    if (table === templateSources) return store.sources;
    if (table === templates) return store.templates;
    return [];
  };

  return {
    select: () => ({
      from: (table: unknown) => {
        const list = getList(table);
        const promise = Promise.resolve(list);
        return Object.assign(promise, {
          orderBy: async () => list,
          where: (_cond: unknown) => ({
            limit: async (_n: number) => list.slice(0, 1),
          }),
        });
      },
    }),
    update: (table: unknown) => ({
      set: (values: Record<string, unknown>) => ({
        where: (_cond: unknown) => ({
          returning: async () => {
            const list = getList(table) as Array<Record<string, unknown>>;
            if (list.length === 0) return [];
            const updated = { ...list[0], ...values };
            list[0] = updated;
            return [updated];
          },
        }),
      }),
    }),
    delete: (table: unknown) => ({
      where: (_cond: unknown) => {
        const execDelete = () => {
          if (table === templates) {
            const removed = [...store.templates];
            store.templates = [];
            return removed;
          }
          if (table === templateSources) {
            const removed = [...store.sources];
            store.sources = [];
            // Simulate FK ON DELETE SET NULL on remaining templates
            store.templates = store.templates.map((t) => ({ ...t, sourceId: null }));
            return removed;
          }
          return [];
        };

        const promise = Promise.resolve().then(() => execDelete());
        return Object.assign(promise, {
          returning: async () => execDelete().map((r) => ({ id: r.id })),
        });
      },
    }),
  } as unknown as Database;
}

async function buildApp(store: FakeStore): Promise<{
  app: FastifyInstance;
  token: string;
  memberToken: string;
}> {
  const app = Fastify();
  await app.register(jwt, { secret: 'test-secret-for-templates' });
  await registerTemplateRoutes(app, createFakeDb(store), '0'.repeat(64));
  await app.ready();
  const token = app.jwt.sign({
    id: '00000000-0000-4000-8000-000000000001',
    email: 'tester@example.com',
    role: 'admin',
  });
  const memberToken = app.jwt.sign({
    id: '00000000-0000-4000-8000-000000000002',
    email: 'member@example.com',
    role: 'member',
  });
  return { app, token, memberToken };
}

function makeSampleStore(): FakeStore {
  return {
    sources: [
      {
        id: SOURCE_ID,
        name: 'Corp Security CI',
        gitUrl: 'https://gitlab.example.com/sec/templates.git',
        branch: 'main',
        credentialId: null,
        lastCommitSha: 'abcdef1234',
        lastSyncedAt: new Date(),
        createdAt: new Date(),
      },
    ],
    templates: [
      {
        id: TEMPLATE_ID,
        sourceId: SOURCE_ID,
        folderPath: '/sec',
        name: 'trivy.yml',
        yamlContent: 'stages:\n  - security\n',
        commitSha: 'abcdef1234',
        updatedAt: new Date(),
      },
    ],
  };
}

describe('template & template-source routes', () => {
  it('deletes a template by id', async () => {
    const store = makeSampleStore();
    const { app, token } = await buildApp(store);
    try {
      const res = await app.inject({
        method: 'DELETE',
        url: `/api/templates/${TEMPLATE_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ deleted: true });
      expect(store.templates).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('returns 404 when deleting a missing template', async () => {
    const store: FakeStore = { sources: [], templates: [] };
    const { app, token } = await buildApp(store);
    try {
      const res = await app.inject({
        method: 'DELETE',
        url: `/api/templates/${MISSING_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('updates a template source', async () => {
    const store = makeSampleStore();
    const { app, token } = await buildApp(store);
    try {
      const res = await app.inject({
        method: 'PUT',
        url: `/api/template-sources/${SOURCE_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: {
          name: 'Updated Corp CI',
          branch: 'develop',
        },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.source.name).toBe('Updated Corp CI');
      expect(body.source.branch).toBe('develop');
    } finally {
      await app.close();
    }
  });

  it('deletes a template source and keeps synced templates as custom by default', async () => {
    const store = makeSampleStore();
    const { app, token } = await buildApp(store);
    try {
      const res = await app.inject({
        method: 'DELETE',
        url: `/api/template-sources/${SOURCE_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ deleted: true, deletedTemplatesCount: 0 });
      expect(store.sources).toHaveLength(0);
      expect(store.templates).toHaveLength(1);
      expect(store.templates[0].sourceId).toBeNull();
    } finally {
      await app.close();
    }
  });

  it('deletes a template source and its synced templates when deleteTemplates=true', async () => {
    const store = makeSampleStore();
    const { app, token } = await buildApp(store);
    try {
      const res = await app.inject({
        method: 'DELETE',
        url: `/api/template-sources/${SOURCE_ID}?deleteTemplates=true`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ deleted: true, deletedTemplatesCount: 1 });
      expect(store.sources).toHaveLength(0);
      expect(store.templates).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('rejects member mutations on templates and template sources with 403 while allowing reads and validate', async () => {
    const store = makeSampleStore();
    const { app, memberToken } = await buildApp(store);
    try {
      const mutationCalls = [
        {
          method: 'POST' as const,
          url: '/api/template-sources',
          payload: { name: 'Evil', gitUrl: 'https://github.com/acme/tpl.git', branch: 'main' },
        },
        {
          method: 'PUT' as const,
          url: `/api/template-sources/${SOURCE_ID}`,
          payload: { name: 'Hijacked' },
        },
        {
          method: 'DELETE' as const,
          url: `/api/template-sources/${SOURCE_ID}`,
        },
        {
          method: 'POST' as const,
          url: `/api/template-sources/${SOURCE_ID}/sync`,
        },
        {
          method: 'POST' as const,
          url: '/api/templates',
          payload: { folderPath: '/custom', name: 'evil.yml', yamlContent: 'stages:\n  - test\n' },
        },
        {
          method: 'PUT' as const,
          url: `/api/templates/${TEMPLATE_ID}`,
          payload: { name: 'hijacked.yml' },
        },
        {
          method: 'DELETE' as const,
          url: `/api/templates/${TEMPLATE_ID}`,
        },
      ];

      for (const req of mutationCalls) {
        const res = await app.inject({
          ...req,
          headers: { authorization: `Bearer ${memberToken}` },
        });
        expect(res.statusCode).toBe(403);
      }

      // Read-only and validate endpoints remain available to members
      const listTemplatesRes = await app.inject({
        method: 'GET',
        url: '/api/templates',
        headers: { authorization: `Bearer ${memberToken}` },
      });
      expect(listTemplatesRes.statusCode).toBe(200);

      const listSourcesRes = await app.inject({
        method: 'GET',
        url: '/api/template-sources',
        headers: { authorization: `Bearer ${memberToken}` },
      });
      expect(listSourcesRes.statusCode).toBe(200);

      const validateRes = await app.inject({
        method: 'POST',
        url: '/api/templates/validate',
        headers: { authorization: `Bearer ${memberToken}` },
        payload: {
          yamlContent: 'stages:\n  - security\njob1:\n  stage: security\n  image: alpine:3.20\n  script:\n    - echo ok\n',
        },
      });
      expect(validateRes.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});
