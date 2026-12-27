import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import {
  credentials,
  encryptSecret,
  projects,
  scans,
  systemPolicies,
  templateSources,
  type CredentialType,
  type Database,
} from '@scanner/db';
import { describe, expect, it, vi } from 'vitest';
import { registerCredentialRoutes } from './credentials.js';

const MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const USER_A = '00000000-0000-4000-8000-000000000001';
const USER_B = '00000000-0000-4000-8000-000000000002';
const ADMIN_ID = '00000000-0000-4000-8000-000000000099';
const CRED_A_ID = '11111111-2222-4333-8444-555555555501';
const CRED_B_ID = '11111111-2222-4333-8444-555555555502';
const CRED_ORPHAN_ID = '11111111-2222-4333-8444-555555555503';

interface CredRow {
  id: string;
  name: string;
  type: CredentialType;
  description: string | null;
  encryptedPayload: string;
  expiresAt: Date | null;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface FakeStore {
  credentials: CredRow[];
  templateSources: Array<{ id: string; name: string; credentialId: string | null }>;
  systemPolicies: Array<{ id: string; defectdojoConfig: { credentialId?: string } }>;
  projects: Array<{ id: string; defaultCredentialId: string | null }>;
  scans: Array<{ id: string; credentialId: string | null }>;
}

function makeStore(): FakeStore {
  const now = new Date();
  return {
    credentials: [
      {
        id: CRED_A_ID,
        name: 'User A Dojo Secret',
        type: 'scanner_secret',
        description: null,
        encryptedPayload: encryptSecret(JSON.stringify({ apiToken: 'dojo-secret-a' }), MASTER_KEY),
        expiresAt: null,
        createdBy: USER_A,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: CRED_B_ID,
        name: 'User B Git PAT',
        type: 'git_pat',
        description: null,
        encryptedPayload: encryptSecret(JSON.stringify({ token: 'ghp_secret_b' }), MASTER_KEY),
        expiresAt: null,
        createdBy: USER_B,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: CRED_ORPHAN_ID,
        name: 'Orphan Secret',
        type: 'scanner_secret',
        description: null,
        encryptedPayload: encryptSecret(JSON.stringify({ apiToken: 'orphan-secret' }), MASTER_KEY),
        expiresAt: null,
        createdBy: null,
        createdAt: now,
        updatedAt: now,
      },
    ],
    templateSources: [{ id: 'src-1', name: 'Corp CI', credentialId: CRED_A_ID }],
    systemPolicies: [],
    projects: [{ id: 'proj-1', defaultCredentialId: CRED_A_ID }],
    scans: [{ id: 'scan-1', credentialId: CRED_A_ID }],
  };
}

function extractUuids(cond: unknown): string[] {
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
    }
    if (Array.isArray(rec.queryChunks)) {
      rec.queryChunks.forEach(visit);
    }
  };
  visit(cond);
  return found;
}

function createFakeDb(store: FakeStore): Database {
  const getTableRows = (table: unknown): Array<Record<string, unknown>> => {
    if (table === credentials) return store.credentials as unknown as Array<Record<string, unknown>>;
    if (table === templateSources) return store.templateSources as unknown as Array<Record<string, unknown>>;
    if (table === systemPolicies) return store.systemPolicies as unknown as Array<Record<string, unknown>>;
    if (table === projects) return store.projects as unknown as Array<Record<string, unknown>>;
    if (table === scans) return store.scans as unknown as Array<Record<string, unknown>>;
    return [];
  };

  const filterCredsByCondition = (cond: unknown): CredRow[] => {
    const ids = extractUuids(cond);
    if (ids.length === 0) return [...store.credentials];
    // Match rows whose id OR createdBy matches every UUID in the condition
    const byId = store.credentials.filter((c) => ids.includes(c.id));
    if (byId.length > 0) {
      return byId.filter((c) =>
        ids.every((id) => c.id === id || c.createdBy === id),
      );
    }
    return store.credentials.filter((c) => c.createdBy !== null && ids.includes(c.createdBy));
  };

  return {
    select: () => ({
      from: (table: unknown) => {
        const allRows = () => [...getTableRows(table)];
        const promise = Promise.resolve().then(() => allRows());
        return Object.assign(promise, {
          innerJoin: () => Promise.resolve([]),
          orderBy: () => Promise.resolve(allRows()),
          where: (cond: unknown) => {
            const matched = () =>
              table === credentials ? filterCredsByCondition(cond) : allRows();
            const wherePromise = Promise.resolve().then(() => matched());
            return Object.assign(wherePromise, {
              orderBy: () => Promise.resolve(matched()),
              limit: (n: number) => Promise.resolve(matched().slice(0, n)),
            });
          },
        });
      },
    }),
    update: (table: unknown) => ({
      set: (values: Record<string, unknown>) => ({
        where: (cond: unknown) => {
          const runUpdate = async () => {
            if (table === systemPolicies) {
              const ids = extractUuids(cond);
              const updatedRows: Array<Record<string, unknown>> = [];
              store.systemPolicies = store.systemPolicies.map((pol) => {
                if (ids.includes(pol.id)) {
                  const next = { ...pol, ...values } as FakeStore['systemPolicies'][number];
                  updatedRows.push(next);
                  return next;
                }
                return pol;
              });
              return updatedRows;
            }
            if (table !== credentials) return [];
            const matched = filterCredsByCondition(cond);
            if (matched.length === 0) return [];
            const target = matched[0]!;
            const idx = store.credentials.findIndex((c) => c.id === target.id);
            const updated = { ...target, ...values } as CredRow;
            store.credentials[idx] = updated;
            return [updated];
          };
          const promise = Promise.resolve().then(runUpdate);
          return Object.assign(promise, {
            returning: () => promise,
          });
        },
      }),
    }),
    delete: (table: unknown) => ({
      where: (cond: unknown) => ({
        returning: async () => {
          if (table !== credentials) return [];
          const matched = filterCredsByCondition(cond);
          const removedIds = new Set(matched.map((c) => c.id));
          store.credentials = store.credentials.filter((c) => !removedIds.has(c.id));
          // Simulate FK ON DELETE SET NULL on referencing tables
          store.templateSources = store.templateSources.map((s) =>
            s.credentialId && removedIds.has(s.credentialId) ? { ...s, credentialId: null } : s,
          );
          store.projects = store.projects.map((p) =>
            p.defaultCredentialId && removedIds.has(p.defaultCredentialId)
              ? { ...p, defaultCredentialId: null }
              : p,
          );
          store.scans = store.scans.map((s) =>
            s.credentialId && removedIds.has(s.credentialId) ? { ...s, credentialId: null } : s,
          );
          return matched.map((c) => ({ id: c.id }));
        },
      }),
    }),
  } as unknown as Database;
}

async function buildApp(
  store: FakeStore,
  options?: {
    fetchImpl?: typeof fetch;
    lookupImpl?: (
      hostname: string,
      opts: { all: true },
    ) => Promise<Array<{ address: string; family: number }>>;
  },
) {
  const app: FastifyInstance = Fastify();
  await app.register(jwt, { secret: 'test-secret-for-credentials' });
  await registerCredentialRoutes(
    app,
    createFakeDb(store),
    MASTER_KEY,
    options as never,
  );
  await app.ready();
  const tokenA = app.jwt.sign({ id: USER_A, email: 'a@example.com', role: 'member' });
  const tokenB = app.jwt.sign({ id: USER_B, email: 'b@example.com', role: 'member' });
  const tokenAdmin = app.jwt.sign({ id: ADMIN_ID, email: 'admin@example.com', role: 'admin' });
  return { app, tokenA, tokenB, tokenAdmin };
}

describe('credential routes — ownership & IDOR protection', () => {
  it('lists only own credentials for member and all credentials for admin', async () => {
    const store = makeStore();
    const { app, tokenA, tokenAdmin } = await buildApp(store);
    try {
      const resA = await app.inject({
        method: 'GET',
        url: '/api/credentials',
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(resA.statusCode).toBe(200);
      expect(resA.json().credentials.map((c: { id: string }) => c.id)).toEqual([CRED_A_ID]);

      const resAdmin = await app.inject({
        method: 'GET',
        url: '/api/credentials',
        headers: { authorization: `Bearer ${tokenAdmin}` },
      });
      expect(resAdmin.statusCode).toBe(200);
      expect(resAdmin.json().credentials).toHaveLength(3);
    } finally {
      await app.close();
    }
  });

  it('blocks member from updating another user or orphan credential, while allowing owner and admin', async () => {
    const store = makeStore();
    const { app, tokenA, tokenB, tokenAdmin } = await buildApp(store);
    try {
      const crossRes = await app.inject({
        method: 'PATCH',
        url: `/api/credentials/${CRED_A_ID}`,
        headers: { authorization: `Bearer ${tokenB}` },
        payload: { name: 'Hijacked' },
      });
      expect([403, 404]).toContain(crossRes.statusCode);
      expect(store.credentials.find((c) => c.id === CRED_A_ID)?.name).toBe('User A Dojo Secret');

      const orphanRes = await app.inject({
        method: 'PATCH',
        url: `/api/credentials/${CRED_ORPHAN_ID}`,
        headers: { authorization: `Bearer ${tokenB}` },
        payload: { name: 'Hijacked Orphan' },
      });
      expect([403, 404]).toContain(orphanRes.statusCode);

      const ownerRes = await app.inject({
        method: 'PATCH',
        url: `/api/credentials/${CRED_A_ID}`,
        headers: { authorization: `Bearer ${tokenA}` },
        payload: { name: 'Renamed by Owner' },
      });
      expect(ownerRes.statusCode).toBe(200);
      expect(ownerRes.json().credential.name).toBe('Renamed by Owner');

      const adminRes = await app.inject({
        method: 'PATCH',
        url: `/api/credentials/${CRED_A_ID}`,
        headers: { authorization: `Bearer ${tokenAdmin}` },
        payload: { name: 'Renamed by Admin' },
      });
      expect(adminRes.statusCode).toBe(200);
      expect(adminRes.json().credential.name).toBe('Renamed by Admin');
    } finally {
      await app.close();
    }
  });

  it('blocks member from deleting another user credential and handles DELETE + FK SET NULL lifecycle cleanly', async () => {
    const store = makeStore();
    store.systemPolicies.push({
      id: '55555555-5555-4555-8555-555555555555',
      defectdojoConfig: { credentialId: CRED_A_ID },
    });
    const { app, tokenA, tokenB } = await buildApp(store);
    try {
      const crossDel = await app.inject({
        method: 'DELETE',
        url: `/api/credentials/${CRED_A_ID}`,
        headers: { authorization: `Bearer ${tokenB}` },
      });
      expect([403, 404]).toContain(crossDel.statusCode);
      expect(store.credentials.some((c) => c.id === CRED_A_ID)).toBe(true);

      const ownerDel = await app.inject({
        method: 'DELETE',
        url: `/api/credentials/${CRED_A_ID}`,
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(ownerDel.statusCode).toBe(204);
      expect(store.templateSources[0]?.credentialId).toBeNull();
      expect(store.projects[0]?.defaultCredentialId).toBeNull();
      expect(store.scans[0]?.credentialId).toBeNull();
      // Linked DefectDojo credentialId in system_policies must also be cleared
      expect(store.systemPolicies[0]?.defectdojoConfig.credentialId).toBeUndefined();

      const listAfter = await app.inject({
        method: 'GET',
        url: '/api/credentials',
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(listAfter.statusCode).toBe(200);
      expect(listAfter.json().credentials).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('blocks member from exfiltrating another user credential via POST /api/credentials/test', async () => {
    const store = makeStore();
    const mockFetch = vi.fn();
    const { app, tokenB } = await buildApp(store, {
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/credentials/test',
        headers: { authorization: `Bearer ${tokenB}` },
        payload: {
          credentialId: CRED_A_ID,
          testUrl: 'https://attacker.example.com',
        },
      });
      expect([403, 404]).toContain(res.statusCode);
      expect(mockFetch).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});

describe('POST /api/credentials/test — SSRF hardening for scanner_secret', () => {
  it.each([
    'http://127.0.0.1:4000',
    'http://localhost:8080',
    'http://169.254.169.254/latest/meta-data',
    'http://[::1]:8080',
    'http://[::ffff:127.0.0.1]:4000',
    'http://docker-proxy:2375',
    'http://postgres:5432',
    'http://redis:6379',
    'file:///etc/passwd',
    'https://user:pass@dojo.example.com',
  ])('blocks SSRF testUrl %s without issuing fetch', async (badUrl) => {
    const store = makeStore();
    const mockFetch = vi.fn();
    const { app, tokenA } = await buildApp(store, {
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/credentials/test',
        headers: { authorization: `Bearer ${tokenA}` },
        payload: {
          credentialId: CRED_A_ID,
          testUrl: badUrl,
        },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().ok).toBe(false);
      expect(mockFetch).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('rejects 3xx redirects during scanner_secret test', async () => {
    const store = makeStore();
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 302,
      headers: new Headers({ location: 'http://169.254.169.254/' }),
    });
    const { app, tokenA } = await buildApp(store, {
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/credentials/test',
        headers: { authorization: `Bearer ${tokenA}` },
        payload: {
          credentialId: CRED_A_ID,
          testUrl: 'https://dojo.example.com',
        },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().ok).toBe(false);
      expect(res.json().message).toMatch(/redirect/i);
      expect(mockFetch).toHaveBeenCalledWith(
        'https://dojo.example.com/api/v2/product_types/?limit=1',
        expect.objectContaining({ redirect: 'manual' }),
      );
    } finally {
      await app.close();
    }
  });

  it('blocks scanner_secret test when hostname resolves to loopback IP', async () => {
    const store = makeStore();
    const mockFetch = vi.fn();
    const mockLookup = vi.fn().mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
    const { app, tokenA } = await buildApp(store, {
      fetchImpl: mockFetch as unknown as typeof fetch,
      lookupImpl: mockLookup,
    });
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/credentials/test',
        headers: { authorization: `Bearer ${tokenA}` },
        payload: {
          credentialId: CRED_A_ID,
          testUrl: 'https://rebind.example.com',
        },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().ok).toBe(false);
      expect(mockFetch).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('explains a rejected DefectDojo token without repeating it', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValue(new Response('{"detail":"Invalid token."}', { status: 403 }));
    const { app, tokenA } = await buildApp(makeStore(), {
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/credentials/test',
        headers: { authorization: `Bearer ${tokenA}` },
        payload: { credentialId: CRED_A_ID, testUrl: 'https://dojo.example.com' },
      });
      expect(res.json().ok).toBe(false);
      expect(res.json().message).toContain('Token ไม่ถูกต้อง');
      const sent = mockFetch.mock.calls[0]![1].headers.Authorization.replace('Token ', '');
      expect(res.body).not.toContain(sent);
    } finally {
      await app.close();
    }
  });

  it('allows valid DefectDojo URLs including dev-dojo defectdojo-nginx', async () => {
    const store = makeStore();
    const mockFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    const { app, tokenA } = await buildApp(store, {
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/credentials/test',
        headers: { authorization: `Bearer ${tokenA}` },
        payload: {
          credentialId: CRED_A_ID,
          testUrl: 'http://defectdojo-nginx:8080',
        },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().ok).toBe(true);
    } finally {
      await app.close();
    }
  });
});

describe('claiming ownerless credentials', () => {
  it('lets only an admin take ownership, and only when there is no owner', async () => {
    const store = makeStore();
    const { app, tokenA, tokenAdmin } = await buildApp(store);
    const claim = (id: string, token: string) =>
      app.inject({
        method: 'POST',
        url: `/api/credentials/${id}/claim`,
        headers: { authorization: `Bearer ${token}` },
      });
    const ownerOf = (id: string) => store.credentials.find((c) => c.id === id)?.createdBy;
    try {
      expect((await claim(CRED_ORPHAN_ID, tokenA)).statusCode).toBe(403);
      expect(ownerOf(CRED_ORPHAN_ID)).toBeNull();
      expect((await claim(CRED_ORPHAN_ID, tokenAdmin)).statusCode).toBe(200);
      expect(ownerOf(CRED_ORPHAN_ID)).toBe(ADMIN_ID);
      expect((await claim(CRED_A_ID, tokenAdmin)).statusCode).toBe(409);
      expect(ownerOf(CRED_A_ID)).toBe(USER_A);
    } finally {
      await app.close();
    }
  });
});
