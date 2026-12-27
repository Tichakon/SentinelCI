import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { projects, users, type Database, type UserRole } from '@scanner/db';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { createSessionVerifier, hashPassword, registerAuthRoutes } from './auth.js';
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
const HASH = hashPassword(PASSWORD);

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
        if (table === projects) {
          return {
            groupBy: async () =>
              [...new Set(store.projects.map((p) => p.createdBy))].map((createdBy) => ({
                createdBy,
                total: store.projects.filter((p) => p.createdBy === createdBy).length,
              })),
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
    delete: () => ({
      where: async (c: SQL) => {
        const gone = new Set(match(c));
        store.users = store.users.filter((u) => !gone.has(u));
      },
    }),
  };
  return db as unknown as Database;
}

async function setup(initial: UserRow[] = [], allowRegistration = false) {
  const store = { users: initial, projects: [] as Array<{ createdBy: string }> };
  const db = createFakeDb(store);
  const app = Fastify();
  await app.register(jwt, { secret: 'test-secret', trusted: createSessionVerifier(db) });
  await registerAuthRoutes(app, db, { allowRegistration });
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
  return { app, store, call, login };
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
