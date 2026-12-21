import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import { credentials, encryptSecret, projects, type Database } from '@scanner/db';
import { describe, expect, it } from 'vitest';
import { registerGitRoutes } from './git.js';

const MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const USER_A = '00000000-0000-4000-8000-000000000001';
const USER_B = '00000000-0000-4000-8000-000000000002';
const CRED_A_ID = '11111111-2222-4333-8444-555555555501';

function fakeDb(): Database {
  const credRow = {
    id: CRED_A_ID,
    name: 'User A PAT',
    type: 'git_pat',
    encryptedPayload: encryptSecret(JSON.stringify({ token: 'ghp_user_a_secret' }), MASTER_KEY),
    createdBy: USER_A,
  };

  return {
    select: () => ({
      from: (table: unknown) => ({
        where: () => {
          const rows = table === credentials ? [credRow] : [];
          const promise = Promise.resolve(table === projects ? [] : rows);
          return Object.assign(promise, {
            limit: async () => rows,
          });
        },
      }),
    }),
  } as unknown as Database;
}

async function buildApp() {
  const app: FastifyInstance = Fastify();
  await app.register(jwt, { secret: 'test-secret-for-git' });
  await registerGitRoutes(app, fakeDb(), MASTER_KEY);
  await app.ready();
  const tokenA = app.jwt.sign({ id: USER_A, email: 'a@example.com', role: 'member' });
  const tokenB = app.jwt.sign({ id: USER_B, email: 'b@example.com', role: 'member' });
  return { app, tokenA, tokenB };
}

describe('git routes — credential ownership & SSRF protection', () => {
  it('blocks member from using another user credential in GET /api/git/branches', async () => {
    const { app, tokenB } = await buildApp();
    try {
      const res = await app.inject({
        method: 'GET',
        url: `/api/git/branches?repoUrl=${encodeURIComponent('https://github.com/acme/app.git')}&credentialId=${CRED_A_ID}`,
        headers: { authorization: `Bearer ${tokenB}` },
      });
      expect([403, 404]).toContain(res.statusCode);
    } finally {
      await app.close();
    }
  });

  it('rejects embedded credentials in GET /api/git/branches', async () => {
    const { app, tokenA } = await buildApp();
    try {
      const res = await app.inject({
        method: 'GET',
        url: `/api/git/branches?repoUrl=${encodeURIComponent('https://user:pass@github.com/acme/app.git')}`,
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('blocks member from exfiltrating another user credential via POST /api/git/provider-repos', async () => {
    const { app, tokenB } = await buildApp();
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/git/provider-repos',
        headers: { authorization: `Bearer ${tokenB}` },
        payload: {
          provider: 'gitlab',
          baseUrl: 'https://attacker.example.com',
          credentialId: CRED_A_ID,
        },
      });
      expect([403, 404]).toContain(res.statusCode);
    } finally {
      await app.close();
    }
  });

  it('blocks SSRF baseUrl in POST /api/git/provider-repos', async () => {
    const { app, tokenA } = await buildApp();
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/git/provider-repos',
        headers: { authorization: `Bearer ${tokenA}` },
        payload: {
          provider: 'gitlab',
          baseUrl: 'http://127.0.0.1:4000',
          credentialId: CRED_A_ID,
        },
      });
      expect([400, 502]).toContain(res.statusCode);
      expect(res.json().error).toMatch(/ความปลอดภัย|host|ไม่อนุญาต/i);
    } finally {
      await app.close();
    }
  });
});
