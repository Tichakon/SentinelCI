import { isIP } from 'node:net';
import { allowsInsecureDefaults, resolveVaultMasterKey } from '@scanner/db';
import { loadNotificationConfig, type NotificationConfig } from './services/notifications/config.js';

export interface AppConfig {
  port: number;
  host: string;
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  masterEncryptionKey: string;
  corsOrigin: string;
  egressAllowlistFile: string;
  allowRegistration: boolean;
  trustProxy: string[] | false;
  /** Same variable as the worker's; only shown in the settings. */
  workerConcurrency: number | null;
  notifications: NotificationConfig;
}

type Env = Record<string, string | undefined>;

const DEV_JWT_SECRET = 'dev-jwt-secret-change-in-production';
// Values that were ever published in this repository
const PUBLISHED_JWT_SECRETS = new Set([
  DEV_JWT_SECRET,
  'change-me-in-production-jwt-secret',
  'change-me-jwt-signing-secret',
]);
const MIN_JWT_SECRET_LENGTH = 32;

export function resolveJwtSecret(env: Env): string {
  const secret = env.JWT_SECRET?.trim() ?? '';
  if (allowsInsecureDefaults(env)) {
    return secret || DEV_JWT_SECRET;
  }
  if (secret.length < MIN_JWT_SECRET_LENGTH || PUBLISHED_JWT_SECRETS.has(secret)) {
    throw new Error(
      `JWT_SECRET is missing, shorter than ${MIN_JWT_SECRET_LENGTH} characters or a published default. ` +
        'Set a private value in .env, for example from "openssl rand -hex 32". Everyone signs in again once.',
    );
  }
  return secret;
}

/**
 * Reverse proxies whose X-Forwarded-For header is believed. Only exact addresses and ranges:
 * trusting everyone would let clients invent an address and escape the sign-in limits.
 */
export function parseTrustProxy(raw: string | undefined): string[] | false {
  const entries = (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (entries.length === 0) {
    return false;
  }
  for (const entry of entries) {
    const [address = '', prefix, ...rest] = entry.split('/');
    const version = isIP(address);
    const validPrefix =
      prefix === undefined ||
      (/^\d{1,3}$/.test(prefix) && Number(prefix) > 0 && Number(prefix) <= (version === 4 ? 32 : 128));
    if (version === 0 || !validPrefix || rest.length > 0) {
      throw new Error(
        'Invalid TRUST_PROXY: use comma-separated IP addresses or ranges of your reverse proxy, e.g. 172.18.0.1',
      );
    }
  }
  return entries;
}

/** Read on its own by request handlers, which must not depend on the startup secrets. */
export function resolveCorsOrigin(env: Env): string {
  return env.CORS_ORIGIN ?? '*';
}

export function loadConfig(): AppConfig {
  const port = Number(process.env.PORT ?? 4000);
  if (!Number.isFinite(port) || port <= 0) {
    throw new Error(`Invalid PORT: ${process.env.PORT}`);
  }

  return {
    port,
    host: process.env.HOST ?? '0.0.0.0',
    databaseUrl:
      process.env.DATABASE_URL ??
      'postgres://scanner:scanner@localhost:5432/scanner',
    redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
    jwtSecret: resolveJwtSecret(process.env),
    masterEncryptionKey: resolveVaultMasterKey(process.env),
    corsOrigin: resolveCorsOrigin(process.env),
    egressAllowlistFile: process.env.EGRESS_ALLOWLIST_FILE ?? '',
    // Closed unless explicitly enabled; the first account can always be created
    allowRegistration: process.env.ALLOW_REGISTRATION?.trim().toLowerCase() === 'true',
    trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
    workerConcurrency: Number.parseInt(process.env.WORKER_CONCURRENCY ?? '', 10) || null,
    notifications: loadNotificationConfig(process.env),
  };
}
