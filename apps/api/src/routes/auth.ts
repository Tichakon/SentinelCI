import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, count, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { users, type Database, type UserRole } from '@scanner/db';

export interface JwtUserPayload {
  id: string;
  email: string;
  role: UserRole;
  /** Password version: changes with the password, so older tokens stop working. */
  pv?: string;
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: JwtUserPayload;
    user: JwtUserPayload;
  }
}

const SCRYPT_KEYLEN = 64;

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) {
    return false;
  }
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) {
    return false;
  }
  const derived = scryptSync(password, salt, SCRYPT_KEYLEN);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(derived, expected);
}

export async function authenticate(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    await request.jwtVerify();
  } catch {
    return reply.code(401).send({ error: 'Unauthorized' });
  }
}

export async function requireAdmin(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    await request.jwtVerify();
  } catch {
    return reply.code(401).send({ error: 'Unauthorized' });
  }
  if (request.user.role !== 'admin') {
    return reply.code(403).send({ error: 'Forbidden: admin role required' });
  }
}

export function isAdmin(user: JwtUserPayload): boolean {
  return user.role === 'admin';
}

export function canAccessOwnedResource(
  ownerId: string | null | undefined,
  user: JwtUserPayload,
): boolean {
  if (isAdmin(user)) {
    return true;
  }
  return typeof ownerId === 'string' && ownerId.length > 0 && ownerId === user.id;
}

export const newAccountSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(8).max(128),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8).max(128),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

function passwordVersion(passwordHash: string): string {
  return createHash('sha256').update(passwordHash).digest('hex').slice(0, 16);
}

function toSessionPayload(
  user: { id: string; email: string; role: UserRole },
  passwordHash: string,
): JwtUserPayload {
  return { id: user.id, email: user.email, role: user.role, pv: passwordVersion(passwordHash) };
}

/**
 * `trusted` hook for @fastify/jwt: checks every token against the database, so deleting a user or
 * changing a password ends existing sessions at once, and the role always comes from the database.
 */
export function createSessionVerifier(db: Database) {
  return async (_request: FastifyRequest, token: { [k: string]: any }): Promise<boolean> => {
    if (typeof token.id !== 'string' || typeof token.pv !== 'string') {
      return false;
    }
    const [user] = await db
      .select({ email: users.email, role: users.role, passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, token.id))
      .limit(1);
    if (!user || passwordVersion(user.passwordHash) !== token.pv) {
      return false;
    }
    token.email = user.email;
    token.role = user.role;
    return true;
  };
}

type UserStore = Pick<Database, 'select' | 'insert' | 'execute'>;

// Arbitrary constant: serializes account creation/deletion across API instances
const USER_CHANGES_LOCK_ID = 35_001;

export async function lockUserChanges(tx: UserStore): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(${USER_CHANGES_LOCK_ID})`);
}

async function hasUsers(store: UserStore): Promise<boolean> {
  const [{ total }] = await store.select({ total: count() }).from(users);
  return Number(total) > 0;
}

/** Returns null when the email is already registered. Call inside `lockUserChanges`. */
export async function createUser(
  store: UserStore,
  input: { email: string; passwordHash: string; role: UserRole },
) {
  const email = input.email.trim().toLowerCase();
  const existing = await store
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  if (existing.length > 0) {
    return null;
  }
  const [created] = await store
    .insert(users)
    .values({ email, passwordHash: input.passwordHash, role: input.role })
    .returning({
      id: users.id,
      email: users.email,
      role: users.role,
      createdAt: users.createdAt,
    });
  return created;
}

export interface AuthRouteOptions {
  /** When false, only the first account (admin) can be created through /register. */
  allowRegistration: boolean;
}

export async function registerAuthRoutes(
  app: FastifyInstance,
  db: Database,
  options: AuthRouteOptions = { allowRegistration: false },
): Promise<void> {
  const registrationOpen = async (store: UserStore): Promise<boolean> =>
    options.allowRegistration || !(await hasUsers(store));

  app.get('/api/auth/registration', async () => ({
    registrationOpen: await registrationOpen(db),
  }));

  app.post('/api/auth/register', async (request, reply) => {
    const parsed = newAccountSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ error: 'Invalid input', details: parsed.error.flatten() });
    }

    const closed = { error: 'Registration is closed. Ask an administrator for an account.' };
    if (!(await registrationOpen(db))) {
      return reply.code(403).send(closed);
    }

    const passwordHash = hashPassword(parsed.data.password);
    // Re-check under the lock: two simultaneous first registrations must not both become admin
    const outcome = await db.transaction(async (tx) => {
      await lockUserChanges(tx);
      if (!(await registrationOpen(tx))) {
        return 'closed' as const;
      }
      const role: UserRole = (await hasUsers(tx)) ? 'member' : 'admin';
      return createUser(tx, { email: parsed.data.email, passwordHash, role });
    });
    if (outcome === 'closed') {
      return reply.code(403).send(closed);
    }
    if (!outcome) {
      return reply.code(409).send({ error: 'Email already registered' });
    }

    const created = outcome;
    const token = app.jwt.sign(toSessionPayload(created, passwordHash));

    return reply.code(201).send({ token, user: created });
  });

  app.post('/api/auth/login', async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ error: 'Invalid input', details: parsed.error.flatten() });
    }

    const email = parsed.data.email.trim().toLowerCase();
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
      return reply.code(401).send({ error: 'Invalid email or password' });
    }

    const token = app.jwt.sign(toSessionPayload(user, user.passwordHash));

    return reply.send({
      token,
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        createdAt: user.createdAt,
      },
    });
  });

  app.post(
    '/api/auth/change-password',
    { preHandler: authenticate },
    async (request, reply) => {
      const parsed = changePasswordSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: 'Invalid input', details: parsed.error.flatten() });
      }

      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.id, request.user.id))
        .limit(1);
      if (!user || !verifyPassword(parsed.data.currentPassword, user.passwordHash)) {
        // 400, not 401: the session is still valid
        return reply.code(400).send({ error: 'Current password is incorrect' });
      }

      const passwordHash = hashPassword(parsed.data.newPassword);
      const updated = await db
        .update(users)
        .set({ passwordHash })
        .where(and(eq(users.id, user.id), eq(users.passwordHash, user.passwordHash)))
        .returning({ id: users.id });
      if (updated.length === 0) {
        return reply.code(409).send({ error: 'Password was changed by another request' });
      }

      return reply.send({ token: app.jwt.sign(toSessionPayload(user, passwordHash)) });
    },
  );

  app.get(
    '/api/auth/me',
    { preHandler: authenticate },
    async (request, reply) => {
      const [user] = await db
        .select({
          id: users.id,
          email: users.email,
          role: users.role,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(eq(users.id, request.user.id))
        .limit(1);

      if (!user) {
        return reply.code(404).send({ error: 'User not found' });
      }

      return reply.send({ user });
    },
  );
}
