import Fastify from 'fastify';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import { allowsInsecureDefaults, createDb, keepBackfillingProjectOwners } from '@scanner/db';
import { loadConfig } from './config.js';
import { createQueueService } from './services/queue.js';
import {
  createAttemptLimiter,
  createMemoryAttemptStore,
  createRedisAttemptStore,
  withFallback,
} from './services/attempt-limiter.js';
import { registerAuthRoutes, sessionJwtOptions } from './routes/auth.js';
import { registerUserRoutes } from './routes/users.js';
import { registerCredentialRoutes } from './routes/credentials.js';
import { registerScannerSecretRoutes } from './routes/scanner-secrets.js';
import { registerTemplateRoutes } from './routes/templates.js';
import { registerScanRoutes } from './routes/scans.js';
import { registerScanArtifactRoutes } from './routes/scan-artifacts.js';
import { registerEngagementReportRoutes } from './routes/engagement-report.js';
import { registerSettingsRoutes, syncEgressAllowlistFromDb } from './routes/settings.js';
import { seedDefaultSystemData } from './services/bootstrap-defaults.js';
import { registerProjectRoutes } from './routes/projects.js';
import { registerProjectMemberRoutes } from './routes/project-members.js';
import { registerProjectGroupRoutes } from './routes/project-groups.js';
import { registerGitRoutes } from './routes/git.js';
import { registerScanScheduleRoutes } from './routes/scan-schedules.js';
import { registerNotificationRoutes } from './routes/notifications.js';
import { startNotifications } from './services/notifications/dispatcher.js';
import { createSender } from './services/notifications/sender.js';
import { startScheduler } from './services/scan-scheduler.js';

export async function buildServer() {
  const config = loadConfig();
  const app = Fastify({ logger: true, trustProxy: config.trustProxy });

  if (allowsInsecureDefaults(process.env)) {
    app.log.warn('ALLOW_INSECURE_DEFAULTS is on: published secrets are accepted. Never use this in production.');
  }
  if (config.databaseUrl.includes(':scanner_dev_password@')) {
    app.log.warn('POSTGRES_PASSWORD is still the published default. See docs/DEPLOYMENT.md to change it.');
  }

  await app.register(cors, {
    origin: config.corsOrigin === '*' ? true : config.corsOrigin,
    credentials: true,
    exposedHeaders: ['Retry-After'],
  });

  const { db, pool } = createDb(config.databaseUrl);

  await app.register(jwt, sessionJwtOptions(db, config.jwtSecret));

  const queueService = createQueueService(config.redisUrl);
  const attemptStore = createRedisAttemptStore(config.redisUrl);
  const limiter = createAttemptLimiter(withFallback(attemptStore, createMemoryAttemptStore()));

  app.get('/api/health', async () => {
    return {
      status: 'ok',
      service: '@scanner/api',
      timestamp: new Date().toISOString(),
    };
  });

  await registerAuthRoutes(app, db, {
    allowRegistration: config.allowRegistration,
    limiter,
  });
  await registerUserRoutes(app, db);
  await registerCredentialRoutes(app, db, config.masterEncryptionKey);
  await registerScannerSecretRoutes(app, db, config.masterEncryptionKey);
  await registerTemplateRoutes(app, db, config.masterEncryptionKey);
  await registerScanRoutes(app, db, queueService);
  await registerScanArtifactRoutes(app, db);
  await registerEngagementReportRoutes(app, db, config.masterEncryptionKey);
  await registerProjectRoutes(app, db);
  await registerProjectMemberRoutes(app, db);
  await registerProjectGroupRoutes(app, db);
  await registerGitRoutes(app, db, config.masterEncryptionKey);
  await registerSettingsRoutes(app, db, config.egressAllowlistFile, config.workerConcurrency);
  await registerScanScheduleRoutes(app, db);
  const send = createSender(config.notifications, config.masterEncryptionKey);
  await registerNotificationRoutes(app, db, {
    config: config.notifications,
    vaultKey: config.masterEncryptionKey,
    send,
    limiter,
  });
  await seedDefaultSystemData(db, app.log);
  await keepBackfillingProjectOwners(db, (message) => app.log.info(message));
  await syncEgressAllowlistFromDb(db, config.egressAllowlistFile, app.log);

  const stopScheduler = startScheduler(db, queueService.enqueueScan, app.log);
  const stopNotifications = startNotifications(db, send, config.notifications.webPublicUrl, app.log);

  app.addHook('onClose', async () => {
    stopScheduler();
    stopNotifications();
    attemptStore.close();
    await queueService.close();
    await pool.end();
  });

  return { app, config };
}

async function start() {
  const { app, config } = await buildServer().catch((err: unknown) => {
    console.error(`[api] Cannot start: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
  try {
    await app.listen({ port: config.port, host: config.host });
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

void start();
