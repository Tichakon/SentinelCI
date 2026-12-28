import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { FastifyJWTOptions } from '@fastify/jwt';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, count, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { users, type Database, type UserRole } from '@scanner/db';
import { ipBucket, type AttemptLimiter, type AttemptRule } from '../services/attempt-limiter.js';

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
const MAX_PASSWORD_LENGTH = 128;

/** Signing in is required again after this long, whatever the activity. */
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

const ATTEMPT_WINDOW_SEC = 15 * 60;
// Per address and account, so guessing cannot lock the owner out from elsewhere
const MAX_FAILURES_PER_ACCOUNT = 10;
const MAX_FAILURES_PER_ADDRESS = 50;
const MAX_REGISTRATIONS_PER_ADDRESS = 20;

// Async on purpose: scryptSync would stop every other request while it runs
function deriveKey(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, SCRYPT_KEYLEN, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const derived = await deriveKey(password, salt);
  return `${salt}:${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split(':');
  if (parts.length !== 2) {
    return false;
  }
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) {
    return false;
  }
  const derived = await deriveKey(password, salt);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(derived, expected);
}

// Verified against when the email is unknown, so response time does not reveal who has an account
const UNKNOWN_USER_HASH = `${randomBytes(16).toString('hex')}:${randomBytes(SCRYPT_KEYLEN).toString('hex')}`;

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
  password: z.string().min(8).max(MAX_PASSWORD_LENGTH),
});

export const newPasswordSchema = newAccountSchema.pick({ password: true });

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(MAX_PASSWORD_LENGTH),
  newPassword: z.string().min(8).max(MAX_PASSWORD_LENGTH),
});

const loginSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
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
    // Tokens issued before sessions had a lifetime carry no `exp` and would never end
    if (
      typeof token.id !== 'string' ||
      typeof token.pv !== 'string' ||
      typeof token.exp !== 'number'
    ) {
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

/** The one place that decides how sessions are signed and checked. */
export function sessionJwtOptions(db: Database, secret: string): FastifyJWTOptions {
  return {
    secret,
    sign: { algorithm: 'HS256', expiresIn: `${SESSION_TTL_SECONDS}s` },
    verify: { algorithms: ['HS256'] },
    trusted: createSessionVerifier(db),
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
  limiter: AttemptLimiter;
}

export async function registerAuthRoutes(
  app: FastifyInstance,
  db: Database,
  options: AuthRouteOptions,
): Promise<void> {
  const { limiter } = options;

  /** Counts the attempt; sends 429 and returns false when a limit is reached. */
  const allowAttempt = async (
    request: FastifyRequest,
    reply: FastifyReply,
    rules: AttemptRule[],
  ): Promise<boolean> => {
    const result = await limiter.take(rules);
    if (result.allowed) {
      return true;
    }
    request.log.warn({ ip: request.ip, route: request.routeOptions.url }, 'Too many attempts');
    void reply
      .code(429)
      .header('Retry-After', String(result.retryAfterSec))
      .send({
        error: 'Too many attempts. Try again later.',
        retryAfterSeconds: result.retryAfterSec,
      });
    return false;
  };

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

    const allowed = await allowAttempt(request, reply, [
      {
        key: `register:${ipBucket(request.ip)}`,
        limit: MAX_REGISTRATIONS_PER_ADDRESS,
        windowSec: ATTEMPT_WINDOW_SEC,
      },
    ]);
    if (!allowed) {
      return reply;
    }

    const closed = { error: 'Registration is closed. Ask an administrator for an account.' };
    if (!(await registrationOpen(db))) {
      return reply.code(403).send(closed);
    }

    const passwordHash = await hashPassword(parsed.data.password);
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
    const address = ipBucket(request.ip);
    const addressKey = `login:${address}`;
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    const storedHash = user?.passwordHash ?? UNKNOWN_USER_HASH;
    // Tied to the current password, so an admin reset also lifts the lock at every address
    const accountKey = `login:${address}:${createHash('sha256').update(email).digest('hex')}:${passwordVersion(storedHash)}`;
    const allowed = await allowAttempt(request, reply, [
      { key: addressKey, limit: MAX_FAILURES_PER_ADDRESS, windowSec: ATTEMPT_WINDOW_SEC },
      { key: accountKey, limit: MAX_FAILURES_PER_ACCOUNT, windowSec: ATTEMPT_WINDOW_SEC },
    ]);
    if (!allowed) {
      return reply;
    }

    const matches = await verifyPassword(parsed.data.password, storedHash);
    if (!user || !matches) {
      return reply.code(401).send({ error: 'Invalid email or password' });
    }
    // Only failures count towards the limits
    await Promise.all([limiter.refund([addressKey]), limiter.clear([accountKey])]);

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

      const attemptKey = `change-password:${request.user.id}`;
      const allowed = await allowAttempt(request, reply, [
        { key: attemptKey, limit: MAX_FAILURES_PER_ACCOUNT, windowSec: ATTEMPT_WINDOW_SEC },
      ]);
      if (!allowed) {
        return reply;
      }

      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.id, request.user.id))
        .limit(1);
      if (!user || !(await verifyPassword(parsed.data.currentPassword, user.passwordHash))) {
        // 400, not 401: the session is still valid
        return reply.code(400).send({ error: 'Current password is incorrect' });
      }

      await limiter.clear([attemptKey]);

      const passwordHash = await hashPassword(parsed.data.newPassword);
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
