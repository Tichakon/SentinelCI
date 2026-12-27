import { resolveVaultMasterKey } from '@scanner/db';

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
    jwtSecret: process.env.JWT_SECRET ?? 'dev-jwt-secret-change-in-production',
    masterEncryptionKey: resolveVaultMasterKey(process.env),
    corsOrigin: process.env.CORS_ORIGIN ?? '*',
    egressAllowlistFile: process.env.EGRESS_ALLOWLIST_FILE ?? '',
    // Closed unless explicitly enabled; the first account can always be created
    allowRegistration: process.env.ALLOW_REGISTRATION?.trim().toLowerCase() === 'true',
  };
}
