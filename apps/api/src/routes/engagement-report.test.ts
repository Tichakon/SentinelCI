import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import {
  credentials,
  encryptSecret,
  scans,
  systemPolicies,
  type Database,
} from '@scanner/db';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerEngagementReportRoutes } from './engagement-report.js';

const USER_A = '00000000-0000-4000-8000-000000000001';
const USER_B = '00000000-0000-4000-8000-000000000002';
const ADMIN_ID = '00000000-0000-4000-8000-000000000099';
const SCAN_A_ID = '11111111-2222-4333-8444-555555555501';

function fakeDb(ownerId: string | null): Database {
  return {
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          limit: async () => {
            if (table !== scans) return [];
            return [
              {
                id: SCAN_A_ID,
                projectId: null,
                repoUrl: 'https://github.com/acme/app',
                branch: 'main',
                defectdojoEngagementUrl: null,
                createdBy: ownerId,
              },
            ];
          },
        }),
      }),
    }),
  } as unknown as Database;
}

async function buildApp(ownerId: string | null = USER_A) {
  const app: FastifyInstance = Fastify();
  await app.register(jwt, { secret: 'test-secret-for-engagement-report' });
  await registerEngagementReportRoutes(app, fakeDb(ownerId), '0'.repeat(64));
  await app.ready();
  const tokenA = app.jwt.sign({ id: USER_A, email: 'a@example.com', role: 'member' });
  const tokenB = app.jwt.sign({ id: USER_B, email: 'b@example.com', role: 'member' });
  const tokenAdmin = app.jwt.sign({ id: ADMIN_ID, email: 'admin@example.com', role: 'admin' });
  return { app, tokenA, tokenB, tokenAdmin };
}

describe('GET /api/scans/:id/engagement-report — ownership protection', () => {
  it('blocks member from accessing another user scan engagement report', async () => {
    const { app, tokenB } = await buildApp(USER_A);
    try {
      const res = await app.inject({
        method: 'GET',
        url: `/api/scans/${SCAN_A_ID}/engagement-report?format=html`,
        headers: { authorization: `Bearer ${tokenB}` },
      });
      expect([403, 404]).toContain(res.statusCode);
    } finally {
      await app.close();
    }
  });

  it('allows owner and admin past ownership check', async () => {
    const { app, tokenA, tokenAdmin } = await buildApp(USER_A);
    try {
      const ownerRes = await app.inject({
        method: 'GET',
        url: `/api/scans/${SCAN_A_ID}/engagement-report?format=html`,
        headers: { authorization: `Bearer ${tokenA}` },
      });
      // Scan has no DefectDojo engagement URL, so passing ownership yields 400
      expect(ownerRes.statusCode).toBe(400);

      const adminRes = await app.inject({
        method: 'GET',
        url: `/api/scans/${SCAN_A_ID}/engagement-report?format=html`,
        headers: { authorization: `Bearer ${tokenAdmin}` },
      });
      expect(adminRes.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('resolves DEFECTDOJO_API_TOKEN key from JSON credential payload without failing', async () => {
    const masterKey = 'a'.repeat(64);
    const encryptedPayload = encryptSecret(
      JSON.stringify({ DEFECTDOJO_API_TOKEN: 'dd-secret-token-xyz' }),
      masterKey,
    );

    const dbWithCred = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => ({
            limit: async () => {
              if (table === scans) {
                return [
                  {
                    id: SCAN_A_ID,
                    projectId: null,
                    repoUrl: 'https://github.com/acme/app',
                    branch: 'main',
                    defectdojoEngagementUrl: 'http://dojo.local:8080/engagement/42',
                    createdBy: USER_A,
                  },
                ];
              }
              if (table === systemPolicies) {
                return [
                  {
                    key: 'default',
                    defectdojoConfig: {
                      url: 'http://dojo.local:8080',
                      credentialId: '22222222-2222-4333-8444-555555555501',
                      enabled: true,
                    },
                  },
                ];
              }
              if (table === credentials) {
                return [
                  {
                    id: '22222222-2222-4333-8444-555555555501',
                    encryptedPayload,
                  },
                ];
              }
              return [];
            },
          }),
        }),
      }),
    } as unknown as Database;

    const seenAuthHeaders: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization ?? '';
      seenAuthHeaders.push(auth);

      if (url.includes('/api/v2/engagements/42/')) {
        return new Response(JSON.stringify({ id: 42, name: 'CI - main', product: 1 }), { status: 200 });
      }
      if (url.includes('/api/v2/products/1/')) {
        return new Response(JSON.stringify({ id: 1, name: 'acme-app' }), { status: 200 });
      }
      if (url.includes('/api/v2/tests/')) {
        return new Response(JSON.stringify({ count: 0, next: null, results: [] }), { status: 200 });
      }
      if (url.includes('/api/v2/findings/')) {
        return new Response(JSON.stringify({ count: 0, next: null, results: [] }), { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    });

    const app = Fastify();
    await app.register(jwt, { secret: 'test-secret-for-engagement-report' });
    await registerEngagementReportRoutes(app, dbWithCred, masterKey);
    await app.ready();
    const tokenA = app.jwt.sign({ id: USER_A, email: 'a@example.com', role: 'member' });

    try {
      const res = await app.inject({
        method: 'GET',
        url: `/api/scans/${SCAN_A_ID}/engagement-report?format=html`,
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
      expect(seenAuthHeaders.length).toBeGreaterThan(0);
      for (const h of seenAuthHeaders) {
        expect(h).toBe('Token dd-secret-token-xyz');
      }
    } finally {
      await app.close();
    }
  });
});
