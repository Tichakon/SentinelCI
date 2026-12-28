import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { projectMembers, users, type Database, type UserRole } from '@scanner/db';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAttemptLimiter, createMemoryAttemptStore } from '../services/attempt-limiter.js';
import { hashPassword, registerAuthRoutes, SESSION_TTL_SECONDS, sessionJwtOptions } from './auth.js';
import { registerUserRoutes } from './users.js';

interface UserRow {
  id: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  createdAt: Date;
}

const dialect = new PgDialect();
const PASSWORD = 'correct-horse-1';
const HASH = await hashPassword(PASSWORD);

function makeUser(n: number, role: UserRole): UserRow {
  return {
    id: `00000000-0000-4000-8000-00000000000${n}`,
    email: `user${n}@example.com`,
    passwordHash: HASH,
    role,
    createdAt: new Date(),
  };
}

/** Minimal in-memory `users` table. Transactions run one at a time, like the advisory lock. */
function createFakeDb(store: { users: UserRow[]; projects: Array<{ createdBy: string }> }) {
  const match = (cond?: SQL) => {
    if (!cond) return [...store.users];
    const params = dialect.sqlToQuery(cond).params;
    return store.users.filter((u) => params.every((p) => Object.values(u).includes(p as never)));
  };
  const chain = (get: () => unknown[]): unknown =>
    Object.assign(Promise.resolve().then(get), {
      limit: async (n: number) => get().slice(0, n),
      orderBy: async () => get(),
    });
  let queue: Promise<unknown> = Promise.resolve();
  const db = {
    execute: async () => undefined,
    transaction: (fn: (tx: unknown) => Promise<unknown>) => {
      const run = queue.then(() => fn(db));
      queue = run.catch(() => undefined);
      return run;
    },
    select: (shape?: Record<string, unknown>) => ({
      from: (table: unknown) => {
        // Owned projects per user; real counting and deletion are covered in project-members.test.ts
        if (table === projectMembers) {
          const owners = [...new Set(store.projects.map((p) => p.createdBy))];
          return {
            where: () => ({
              groupBy: async () =>
                owners.map((userId) => {
                  const total = store.projects.filter((p) => p.createdBy === userId).length;
                  return { userId, total, sole: total };
                }),
            }),
          };
        }
        expect(table).toBe(users);
        const rows = (cond?: SQL) => () =>
          shape && 'total' in shape ? [{ total: match(cond).length }] : match(cond);
        return Object.assign(chain(rows()) as object, { where: (c: SQL) => chain(rows(c)) });
      },
    }),
    insert: () => ({
      values: (v: Pick<UserRow, 'email' | 'passwordHash' | 'role'>) => ({
        returning: async () => {
          const created = { ...makeUser(store.users.length + 1, v.role), ...v };
          store.users.push(created);
          const { passwordHash: _hash, ...safe } = created;
          return [safe];
        },
      }),
    }),
    update: () => ({
      set: (v: Partial<UserRow>) => ({
        where: (c: SQL) => ({
          returning: async () => match(c).map((u) => Object.assign(u, v)),
        }),
      }),
    }),
    delete: (table: unknown) => ({
      where: (c: SQL) => {
        if (table === projectMembers) {
          return { returning: async () => [] };
        }
        const gone = new Set(match(c));
        store.users = store.users.filter((u) => !gone.has(u));
        return Promise.resolve();
      },
    }),
  };
  return db as unknown as Database;
}

async function setup(
  initial: UserRow[] = [],
  allowRegistration = false,
  trustProxy: string[] | false = false,
) {
  const store = { users: initial, projects: [] as Array<{ createdBy: string }> };
  const db = createFakeDb(store);
  const app = Fastify({ trustProxy });
  await app.register(jwt, sessionJwtOptions(db, 'test-secret'));
  await registerAuthRoutes(app, db, {
    allowRegistration,
    limiter: createAttemptLimiter(createMemoryAttemptStore()),
  });
  await registerUserRoutes(app, db);
  const call = (method: 'GET' | 'POST' | 'DELETE', url: string, token?: string, payload?: object) =>
    app.inject({
      method,
      url,
      payload,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
  const login = async (email: string, password = PASSWORD) =>
    (await call('POST', '/api/auth/login', undefined, { email, password })).json().token as string;
  const tryLogin = (email: string, password: string, from = '198.51.100.1', forwardedFor?: string) =>
    app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email, password },
      remoteAddress: from,
      headers: forwardedFor ? { 'x-forwarded-for': forwardedFor } : {},
    });
  return { app, store, call, login, tryLogin };
}

const NEW = { email: 'new@example.com', password: 'long-enough-1' };

describe('registration', () => {
  it('lets the very first user register as admin, then closes', async () => {
    const { call } = await setup();
    expect((await call('GET', '/api/auth/registration')).json()).toEqual({ registrationOpen: true });
    const first = await call('POST', '/api/auth/register', undefined, NEW);
    expect(first.statusCode).toBe(201);
    expect(first.json().user.role).toBe('admin');
    expect((await call('GET', '/api/auth/registration')).json()).toEqual({ registrationOpen: false });
    const second = await call('POST', '/api/auth/register', undefined, { ...NEW, email: 'b@example.com' });
    expect(second.statusCode).toBe(403);
  });

  it('creates only one admin when first registrations race', async () => {
    const { call, store } = await setup();
    const res = await Promise.all(
      [1, 2, 3].map((n) =>
        call('POST', '/api/auth/register', undefined, { ...NEW, email: `r${n}@example.com` }),
      ),
    );
    expect(res.map((r) => r.statusCode).sort()).toEqual([201, 403, 403]);
    expect(store.users).toHaveLength(1);
  });

  it('does not reveal whether an email exists while closed', async () => {
    const { call } = await setup([makeUser(1, 'admin')]);
    const res = await call('POST', '/api/auth/register', undefined, { ...NEW, email: 'user1@example.com' });
    expect(res.statusCode).toBe(403);
  });

  it('registers members when ALLOW_REGISTRATION is on', async () => {
    const { call } = await setup([makeUser(1, 'admin')], true);
    const res = await call('POST', '/api/auth/register', undefined, NEW);
    expect(res.statusCode).toBe(201);
    expect(res.json().user.role).toBe('member');
    expect((await call('POST', '/api/auth/register', undefined, NEW)).statusCode).toBe(409);
  });
});

describe('sessions', () => {
  it('keeps existing accounts working and rejects tokens issued without a password version', async () => {
    const { app, call, login } = await setup([makeUser(1, 'admin')]);
    expect((await call('GET', '/api/auth/me', await login('user1@example.com'))).statusCode).toBe(200);
    const legacy = app.jwt.sign({ id: makeUser(1, 'admin').id, email: 'x', role: 'admin' });
    expect((await call('GET', '/api/auth/me', legacy)).statusCode).toBe(401);
  });

  it('takes the role from the database, not from the token', async () => {
    const { call, login, store } = await setup([makeUser(1, 'admin'), makeUser(2, 'admin')]);
    const token = await login('user2@example.com');
    expect((await call('GET', '/api/users', token)).statusCode).toBe(200);
    store.users[1]!.role = 'member';
    expect((await call('GET', '/api/users', token)).statusCode).toBe(403);
  });

  it('changes the password, keeps the new session and revokes older ones', async () => {
    const { call, login } = await setup([makeUser(1, 'admin'), makeUser(2, 'member')]);
    const old = await login('user2@example.com');
    const wrong = await call('POST', '/api/auth/change-password', old, {
      currentPassword: 'nope',
      newPassword: 'brand-new-pass',
    });
    expect(wrong.statusCode).toBe(400);
    const ok = await call('POST', '/api/auth/change-password', old, {
      currentPassword: PASSWORD,
      newPassword: 'brand-new-pass',
    });
    expect(ok.statusCode).toBe(200);
    expect((await call('GET', '/api/auth/me', old)).statusCode).toBe(401);
    expect((await call('GET', '/api/auth/me', ok.json().token)).statusCode).toBe(200);
    expect(await login('user2@example.com', 'brand-new-pass')).toBeTruthy();
    expect(await login('user2@example.com')).toBeUndefined();
  });
});

describe('user management', () => {
  it('is admin only', async () => {
    const { call, login } = await setup([makeUser(1, 'admin'), makeUser(2, 'member')]);
    const member = await login('user2@example.com');
    const target = `/api/users/${makeUser(1, 'admin').id}`;
    expect((await call('GET', '/api/users', member)).statusCode).toBe(403);
    expect((await call('POST', '/api/users', member, NEW)).statusCode).toBe(403);
    expect((await call('DELETE', target, member)).statusCode).toBe(403);
    expect((await call('GET', '/api/users')).statusCode).toBe(401);
  });

  it('creates members only and never returns password hashes', async () => {
    const { call, login, store } = await setup([makeUser(1, 'admin')]);
    const admin = await login('user1@example.com');
    const res = await call('POST', '/api/users', admin, { ...NEW, role: 'admin' });
    expect(res.statusCode).toBe(201);
    expect(res.json().user.role).toBe('member');
    store.projects.push({ createdBy: store.users[1]!.id });
    const list = await call('GET', '/api/users', admin);
    expect(list.body).not.toContain('passwordHash');
    expect(list.json().users.map((u: { projectCount: number }) => u.projectCount)).toEqual([0, 1]);
    expect((await call('POST', '/api/users', admin, NEW)).statusCode).toBe(409);
    expect(await login(NEW.email, NEW.password)).toBeTruthy();
  });

  it('deletes a user, revokes the session at once and does not bring the user back', async () => {
    const { call, login } = await setup([makeUser(1, 'admin'), makeUser(2, 'member')]);
    const admin = await login('user1@example.com');
    const member = await login('user2@example.com');
    const target = `/api/users/${makeUser(2, 'member').id}`;
    expect((await call('DELETE', target, admin)).statusCode).toBe(204);
    expect((await call('GET', '/api/auth/me', member)).statusCode).toBe(401);
    expect((await call('GET', '/api/users', admin)).json().users).toHaveLength(1);
    expect((await call('DELETE', target, admin)).statusCode).toBe(404);
  });

  it('refuses to delete the signed-in admin', async () => {
    const { call, login, store } = await setup([makeUser(1, 'admin')]);
    const admin = await login('user1@example.com');
    const res = await call('DELETE', `/api/users/${makeUser(1, 'admin').id}`, admin);
    expect(res.statusCode).toBe(400);
    expect(store.users).toHaveLength(1);
  });
});

describe('password reset by an admin', () => {
  const [ADMIN_ID, MEMBER_ID] = [makeUser(1, 'admin').id, makeUser(2, 'member').id];
  const member = 'user2@example.com';
  const url = (id: string) => `/api/users/${id}/reset-password`;
  const start = () => setup([makeUser(1, 'admin'), makeUser(2, 'member')]);

  it('is admin only and validates the input', async () => {
    const { call, login } = await start();
    const [admin, user] = [await login('user1@example.com'), await login(member)];
    const password = 'brand-new-pass';
    expect((await call('POST', url(MEMBER_ID), user, { password })).statusCode).toBe(403);
    expect((await call('POST', url(MEMBER_ID), undefined, { password })).statusCode).toBe(401);
    expect((await call('POST', url(MEMBER_ID), admin, { password: 'short' })).statusCode).toBe(400);
    expect((await call('POST', url('nope'), admin, { password })).statusCode).toBe(400);
    expect((await call('POST', url(makeUser(9, 'member').id), admin, { password })).statusCode).toBe(404);
    // Changing one's own password must keep asking for the current one
    expect((await call('POST', url(ADMIN_ID), admin, { password })).statusCode).toBe(400);
  });

  it('replaces the password, ends sessions and reveals nothing', async () => {
    const { call, login, tryLogin } = await start();
    const [admin, user] = [await login('user1@example.com'), await login(member)];
    const res = await call('POST', url(MEMBER_ID), admin, { password: 'brand-new-pass' });
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe('');
    expect((await call('GET', '/api/auth/me', user)).statusCode).toBe(401);
    expect((await tryLogin(member, PASSWORD)).statusCode).toBe(401);
    expect((await tryLogin(member, 'brand-new-pass')).statusCode).toBe(200);
    expect((await call('GET', '/api/auth/me', admin)).statusCode).toBe(200);
  });

  it('lets a locked-out user in with the new password', async () => {
    const { call, login, tryLogin } = await start();
    const admin = await login('user1@example.com');
    for (let i = 0; i < 11; i++) await tryLogin(member, 'wrong', '198.51.100.9');
    expect((await tryLogin(member, PASSWORD, '198.51.100.9')).statusCode).toBe(429);
    await call('POST', url(MEMBER_ID), admin, { password: 'brand-new-pass' });
    expect((await tryLogin(member, 'brand-new-pass', '198.51.100.9')).statusCode).toBe(200);
  });
});

describe('session lifetime', () => {
  afterEach(() => vi.useRealTimers());

  it('ends after seven days', async () => {
    expect(SESSION_TTL_SECONDS).toBe(7 * 24 * 60 * 60);
    vi.useFakeTimers({ toFake: ['Date'] });
    const { call, login } = await setup([makeUser(1, 'admin')]);
    const token = await login('user1@example.com');
    vi.setSystemTime(Date.now() + (SESSION_TTL_SECONDS - 60) * 1000);
    expect((await call('GET', '/api/auth/me', token)).statusCode).toBe(200);
    vi.setSystemTime(Date.now() + 120 * 1000);
    expect((await call('GET', '/api/auth/me', token)).statusCode).toBe(401);
  });

  it('rejects tokens that never expire', async () => {
    const { app, call, login } = await setup([makeUser(1, 'admin')]);
    const { exp: _exp, ...claims } = app.jwt.decode<Record<string, unknown>>(
      await login('user1@example.com'),
    )!;
    const other = Fastify();
    await other.register(jwt, { secret: 'test-secret' });
    const endless = other.jwt.sign(claims as never);
    expect((await call('GET', '/api/auth/me', endless)).statusCode).toBe(401);
  });
});

describe('attempt limits', () => {
  const user = 'user1@example.com';

  it('answers 429 with Retry-After after repeated wrong passwords, even for the right one', async () => {
    const { tryLogin } = await setup([makeUser(1, 'admin')]);
    for (let i = 0; i < 10; i++) expect((await tryLogin(user, 'wrong')).statusCode).toBe(401);
    const res = await tryLogin(user, PASSWORD);
    expect(res.statusCode).toBe(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(res.json().retryAfterSeconds).toBe(Number(res.headers['retry-after']));
  });

  it('does not lock the account for people at another address', async () => {
    const { tryLogin } = await setup([makeUser(1, 'admin')]);
    for (let i = 0; i < 11; i++) await tryLogin(user, 'wrong');
    expect((await tryLogin(user, PASSWORD, '198.51.100.2')).statusCode).toBe(200);
  });

  it('treats unknown emails exactly like known ones', async () => {
    const { tryLogin } = await setup([makeUser(1, 'admin')]);
    const codes = async (email: string, from: string) => {
      const out: number[] = [];
      for (let i = 0; i < 11; i++) out.push((await tryLogin(email, 'wrong', from)).statusCode);
      return out;
    };
    expect(await codes('ghost@example.com', '198.51.100.3')).toEqual(await codes(user, '198.51.100.4'));
  });

  it('limits one address trying many emails', { timeout: 20_000 }, async () => {
    const { tryLogin } = await setup([makeUser(1, 'admin')]);
    for (let i = 0; i < 50; i++) await tryLogin(`guess${i}@example.com`, 'wrong');
    expect((await tryLogin(user, PASSWORD)).statusCode).toBe(429);
  });

  it('never counts successful sign-ins', { timeout: 20_000 }, async () => {
    const { tryLogin } = await setup([makeUser(1, 'admin')]);
    for (let i = 0; i < 60; i++) expect((await tryLogin(user, PASSWORD)).statusCode).toBe(200);
  });

  it('ignores a forged X-Forwarded-For unless it comes from a trusted proxy', async () => {
    const direct = await setup([makeUser(1, 'admin')]);
    for (let i = 0; i < 10; i++) await direct.tryLogin(user, 'wrong', '198.51.100.1', `203.0.113.${i}`);
    expect((await direct.tryLogin(user, PASSWORD, '198.51.100.1', '203.0.113.99')).statusCode).toBe(429);

    const proxied = await setup([makeUser(1, 'admin')], false, ['10.0.0.1']);
    for (let i = 0; i < 11; i++) await proxied.tryLogin(user, 'wrong', '10.0.0.1', '203.0.113.1');
    expect((await proxied.tryLogin(user, PASSWORD, '10.0.0.1', '203.0.113.2')).statusCode).toBe(200);
    // The client adds its own entry in front: only the one written by the proxy counts
    expect(
      (await proxied.tryLogin(user, PASSWORD, '10.0.0.1', '203.0.113.7, 203.0.113.1')).statusCode,
    ).toBe(429);
  });

  it('limits registration and guesses of the current password', async () => {
    const open = await setup([makeUser(1, 'admin')], true);
    const codes: number[] = [];
    for (let i = 0; i < 21; i++) {
      codes.push((await open.call('POST', '/api/auth/register', undefined, NEW)).statusCode);
    }
    expect(codes.at(-1)).toBe(429);

    const { call, login } = await setup([makeUser(1, 'admin')]);
    const token = await login(user);
    const change = (currentPassword: string) =>
      call('POST', '/api/auth/change-password', token, { currentPassword, newPassword: 'brand-new-pass' });
    for (let i = 0; i < 10; i++) expect((await change('wrong')).statusCode).toBe(400);
    expect((await change(PASSWORD)).statusCode).toBe(429);
    expect((await call('GET', '/api/auth/me', token)).statusCode).toBe(200);
  });

  it('rejects oversized passwords before hashing them', async () => {
    const { tryLogin } = await setup([makeUser(1, 'admin')]);
    expect((await tryLogin(user, 'x'.repeat(129))).statusCode).toBe(400);
  });
});
