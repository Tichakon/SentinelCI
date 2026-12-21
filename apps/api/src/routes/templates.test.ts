import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import { templates, templateSources, type Database } from '@scanner/db';
import { describe, expect, it, vi } from 'vitest';
import * as gitSync from '../services/git-sync.js';
import { registerTemplateRoutes } from './templates.js';

vi.mock('../services/git-sync.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/git-sync.js')>();
  return {
    ...actual,
    syncTemplatesFromGit: vi.fn(),
  };
});

const SOURCE_ID = '11111111-2222-4333-8444-555555555551';
const TEMPLATE_ID = '11111111-2222-4333-8444-555555555552';
const TEMPLATE_ID_REMOVED = '11111111-2222-4333-8444-555555555553';
const CUSTOM_TEMPLATE_ID = '11111111-2222-4333-8444-555555555554';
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

function extractIdsFromCond(cond: unknown): string[] {
  const found: string[] = [];
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    const rec = node as Record<string, unknown>;
    if (typeof rec.value === 'string' && /^[0-9a-f-]{36}$/i.test(rec.value)) {
      found.push(rec.value);
    } else if (Array.isArray(rec.value)) {
      for (const item of rec.value) {
        if (typeof item === 'string' && /^[0-9a-f-]{36}$/i.test(item)) {
          found.push(item);
        }
      }
    }
    if (Array.isArray(rec.queryChunks)) {
      rec.queryChunks.forEach(visit);
    }
  };
  visit(cond);
  return found;
}

function createFakeDb(store: FakeStore): { db: Database; transactionCount: () => number } {
  let txCount = 0;
  let seq = 10;

  const getList = (table: unknown) => {
    if (table === templateSources) return store.sources;
    if (table === templates) return store.templates;
    return [];
  };

  const filterByCond = <T extends { id: string; sourceId?: string | null }>(
    list: T[],
    cond: unknown,
  ): T[] => {
    const ids = extractIdsFromCond(cond);
    if (ids.length === 0) return list;
    const byId = list.filter((row) => ids.includes(row.id));
    if (byId.length > 0) return byId;
    return list.filter((row) => row.sourceId != null && ids.includes(row.sourceId));
  };

  const dbObj = {
    select: () => ({
      from: (table: unknown) => {
        const list = getList(table) as Array<{ id: string; sourceId?: string | null }>;
        const promise = Promise.resolve(list);
        return Object.assign(promise, {
          orderBy: async () => list,
          where: (cond: unknown) => {
            const matched = filterByCond(list, cond);
            const wherePromise = Promise.resolve(matched);
            return Object.assign(wherePromise, {
              limit: async (n: number) => matched.slice(0, n),
            });
          },
        });
      },
    }),
    insert: (table: unknown) => ({
      values: (rawValues: Record<string, unknown> | Array<Record<string, unknown>>) => ({
        returning: async () => {
          const items = Array.isArray(rawValues) ? rawValues : [rawValues];
          if (table === templates) {
            const created = items.map((item) => {
              seq += 1;
              const row = {
                id: `aaaaaaaa-bbbb-4ccc-8ddd-${String(seq).padStart(12, '0')}`,
                sourceId: (item.sourceId as string | null) ?? null,
                folderPath: String(item.folderPath ?? '/'),
                name: String(item.name ?? ''),
                yamlContent: String(item.yamlContent ?? ''),
                commitSha: (item.commitSha as string | null) ?? null,
                updatedAt: (item.updatedAt as Date) ?? new Date(),
              };
              store.templates.push(row);
              return row;
            });
            return created;
          }
          return [];
        },
      }),
    }),
    update: (table: unknown) => ({
      set: (values: Record<string, unknown>) => ({
        where: (cond: unknown) => ({
          returning: async () => {
            const list = getList(table) as Array<{ id: string; sourceId?: string | null }>;
            const matched = filterByCond(list, cond);
            if (matched.length === 0) return [];
            const updatedRows: Array<Record<string, unknown>> = [];
            for (const row of matched) {
              const idx = list.findIndex((item) => item.id === row.id);
              if (idx !== -1) {
                const updated = { ...list[idx], ...values };
                list[idx] = updated;
                updatedRows.push(updated);
              }
            }
            return updatedRows;
          },
        }),
      }),
    }),
    delete: (table: unknown) => ({
      where: (cond: unknown) => {
        const execDelete = () => {
          if (table === templates) {
            const matched = filterByCond(store.templates, cond);
            const matchedIds = new Set(matched.map((r) => r.id));
            store.templates = store.templates.filter((r) => !matchedIds.has(r.id));
            return matched;
          }
          if (table === templateSources) {
            const matched = filterByCond(store.sources, cond);
            const matchedIds = new Set(matched.map((r) => r.id));
            store.sources = store.sources.filter((r) => !matchedIds.has(r.id));
            // Simulate FK ON DELETE SET NULL on remaining templates
            store.templates = store.templates.map((t) =>
              t.sourceId && matchedIds.has(t.sourceId) ? { ...t, sourceId: null } : t,
            );
            return matched;
          }
          return [];
        };

        let cached: Array<{ id: string }> | null = null;
        const runOnce = () => {
          if (cached === null) {
            cached = execDelete();
          }
          return cached;
        };

        const promise = Promise.resolve().then(() => runOnce());
        return Object.assign(promise, {
          returning: async () => runOnce().map((r) => ({ id: r.id })),
        });
      },
    }),
    transaction: async <T>(fn: (tx: Database) => Promise<T>): Promise<T> => {
      txCount += 1;
      return fn(dbObj as unknown as Database);
    },
  };

  return {
    db: dbObj as unknown as Database,
    transactionCount: () => txCount,
  };
}

async function buildApp(store: FakeStore): Promise<{
  app: FastifyInstance;
  token: string;
  memberToken: string;
  transactionCount: () => number;
}> {
  const app = Fastify();
  await app.register(jwt, { secret: 'test-secret-for-templates' });
  const { db, transactionCount } = createFakeDb(store);
  await registerTemplateRoutes(app, db, '0'.repeat(64));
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
  return { app, token, memberToken, transactionCount };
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

  it('upserts synced templates inside a transaction preserving existing UUIDs and deleting only removed ones', async () => {
    const store = makeSampleStore();
    store.templates.push(
      {
        id: TEMPLATE_ID_REMOVED,
        sourceId: SOURCE_ID,
        folderPath: '/sec',
        name: 'obsolete.yml',
        yamlContent: 'stages:\n  - old\n',
        commitSha: 'abcdef1234',
        updatedAt: new Date(),
      },
      {
        id: CUSTOM_TEMPLATE_ID,
        sourceId: null,
        folderPath: '/custom',
        name: 'my-custom.yml',
        yamlContent: 'stages:\n  - custom\n',
        commitSha: null,
        updatedAt: new Date(),
      },
    );

    vi.mocked(gitSync.syncTemplatesFromGit).mockResolvedValueOnce({
      commitSha: 'deadbeef99',
      files: [
        {
          folderPath: '/sec',
          name: 'trivy.yml',
          yamlContent: 'stages:\n  - security\n# updated\n',
          commitSha: 'deadbeef99',
        },
        {
          folderPath: '/sec',
          name: 'semgrep.yml',
          yamlContent: 'stages:\n  - sast\n',
          commitSha: 'deadbeef99',
        },
      ],
    });

    const { app, token, transactionCount } = await buildApp(store);
    try {
      const res = await app.inject({
        method: 'POST',
        url: `/api/template-sources/${SOURCE_ID}/sync`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(200);
      expect(transactionCount()).toBe(1);

      const body = res.json();
      expect(body.syncedCount).toBe(2);
      expect(body.source.lastCommitSha).toBe('deadbeef99');

      // Existing template keeps its original UUID and gets updated content
      const updatedTrivy = store.templates.find((t) => t.name === 'trivy.yml');
      expect(updatedTrivy?.id).toBe(TEMPLATE_ID);
      expect(updatedTrivy?.yamlContent).toContain('# updated');
      expect(updatedTrivy?.commitSha).toBe('deadbeef99');

      // New template is inserted
      const newSemgrep = store.templates.find((t) => t.name === 'semgrep.yml');
      expect(newSemgrep).toBeDefined();
      expect(newSemgrep?.sourceId).toBe(SOURCE_ID);

      // Removed template from this source is deleted
      expect(store.templates.find((t) => t.id === TEMPLATE_ID_REMOVED)).toBeUndefined();

      // Custom template (sourceId: null) is untouched
      expect(store.templates.find((t) => t.id === CUSTOM_TEMPLATE_ID)).toBeDefined();
    } finally {
      await app.close();
    }
  });
});
