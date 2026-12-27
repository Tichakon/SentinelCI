import Fastify from 'fastify';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import { createDb } from '@scanner/db';
import { loadConfig } from './config.js';
import { createQueueService } from './services/queue.js';
import { createSessionVerifier, registerAuthRoutes } from './routes/auth.js';
import { registerUserRoutes } from './routes/users.js';
import { registerCredentialRoutes } from './routes/credentials.js';
import { registerTemplateRoutes } from './routes/templates.js';
import { registerScanRoutes } from './routes/scans.js';
import { registerScanArtifactRoutes } from './routes/scan-artifacts.js';
import { registerEngagementReportRoutes } from './routes/engagement-report.js';
import { registerSettingsRoutes, syncEgressAllowlistFromDb } from './routes/settings.js';
import { seedDefaultSystemData } from './services/bootstrap-defaults.js';
import { registerProjectRoutes } from './routes/projects.js';
import { registerProjectGroupRoutes } from './routes/project-groups.js';
import { registerGitRoutes } from './routes/git.js';

export async function buildServer() {
  const config = loadConfig();
  const app = Fastify({ logger: true });

  await app.register(cors, {
    origin: config.corsOrigin === '*' ? true : config.corsOrigin,
    credentials: true,
  });

  const { db, pool } = createDb(config.databaseUrl);

  await app.register(jwt, {
    secret: config.jwtSecret,
    trusted: createSessionVerifier(db),
  });

  const queueService = createQueueService(config.redisUrl);

  app.get('/api/health', async () => {
    return {
      status: 'ok',
      service: '@scanner/api',
      timestamp: new Date().toISOString(),
    };
  });

  await registerAuthRoutes(app, db, { allowRegistration: config.allowRegistration });
  await registerUserRoutes(app, db);
  await registerCredentialRoutes(app, db, config.masterEncryptionKey);
  await registerTemplateRoutes(app, db, config.masterEncryptionKey);
  await registerScanRoutes(app, db, queueService);
  await registerScanArtifactRoutes(app, db);
  await registerEngagementReportRoutes(app, db, config.masterEncryptionKey);
  await registerProjectRoutes(app, db);
  await registerProjectGroupRoutes(app, db);
  await registerGitRoutes(app, db, config.masterEncryptionKey);
  await registerSettingsRoutes(app, db, config.egressAllowlistFile);
  await seedDefaultSystemData(db, app.log);
  await syncEgressAllowlistFromDb(db, config.egressAllowlistFile, app.log);

  app.addHook('onClose', async () => {
    await queueService.close();
    await pool.end();
  });

  return { app, config };
}

async function start() {
  const { app, config } = await buildServer();
  try {
    await app.listen({ port: config.port, host: config.host });
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

void start();
