import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  projects,
  repoUrlMatchKey,
  scanFindings,
  scanJobs,
  scans,
  type Database,
} from '@scanner/db';
import {
  denyRole,
  getProjectAccess,
  getScanRole,
  visibleScans,
} from '../services/project-access.js';
import { authenticate } from './auth.js';
import { canUseCredential, insertScan } from '../services/create-scan.js';
import { validateGitUrl } from '../services/git-sync.js';
import { ensureProjectForRepo } from '../services/project-resolver.js';
import { compareWithPrevious } from '../services/scan-comparison.js';
import { parseIgnorePaths } from '../services/ignore-paths.js';
import type { QueueService } from '../services/queue.js';
import { resolveCorsOrigin } from '../config.js';

const MAX_LOG_BYTES = 512 * 1024;

export function sanitizeFileSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120) || 'job';
}

/**
 * CORS headers for the hijacked SSE response. `reply.hijack()` bypasses the
 * @fastify/cors onSend hook, so the headers must be written manually here.
 * Mirrors the policy in server.ts: `*` reflects the request origin, otherwise
 * only the configured origin is allowed.
 */
function buildSseCorsHeaders(requestOrigin: string | undefined): Record<string, string> {
  const configured = resolveCorsOrigin(process.env);
  const headers: Record<string, string> = { Vary: 'Origin' };
  if (!requestOrigin) {
    return headers;
  }
  if (configured === '*' || configured === requestOrigin) {
    headers['Access-Control-Allow-Origin'] = requestOrigin;
    headers['Access-Control-Allow-Credentials'] = 'true';
  }
  return headers;
}

const jobLogParamSchema = z.object({
  id: z.string().uuid(),
  jobName: z.string().min(1).max(200),
});

const createScanSchema = z.object({
  projectId: z.string().uuid().optional().nullable(),
  repoUrl: z.string().min(1),
  branch: z.string().min(1).max(120).default('main'),
  templateId: z.string().uuid().optional().nullable(),
  credentialId: z.string().uuid().optional().nullable(),
  // Pipeline for this scan only. Runs under the same policy as a repository's own .gitlab-ci.yml
  yamlOverride: z
    .string()
    .max(200_000)
    .refine((v) => v.trim().length > 0, 'YAML override is empty')
    .optional()
    .nullable(),
  // Omitted/null = use the project's default; [] = clone everything
  ignorePaths: z.array(z.string().max(1000)).max(200).optional().nullable(),
});

const idParamSchema = z.object({
  id: z.string().uuid(),
});

export async function registerScanRoutes(
  app: FastifyInstance,
  db: Database,
  queueService: QueueService,
): Promise<void> {
  app.post(
    '/api/scans',
    { preHandler: authenticate },
    async (request, reply) => {
      const parsed = createScanSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: 'Invalid input', details: parsed.error.flatten() });
      }

      let safeRepoUrl: string;
      try {
        safeRepoUrl = validateGitUrl(parsed.data.repoUrl);
      } catch (err) {
        return reply.code(400).send({
          error: err instanceof Error ? err.message : 'Invalid Git URL',
        });
      }

      if (parsed.data.credentialId) {
        if (!(await canUseCredential(db, parsed.data.credentialId, request.user))) {
          return reply.code(404).send({ error: 'Selected credential not found' });
        }
      }

      const branch = parsed.data.branch.trim();

      let requestedIgnorePaths: string[] | null | undefined;
      if (parsed.data.ignorePaths) {
        const ignoreResult = parseIgnorePaths(parsed.data.ignorePaths);
        if (!ignoreResult.ok) {
          return reply.code(400).send({ error: ignoreResult.error });
        }
        requestedIgnorePaths = ignoreResult.paths;
      }

      let resolvedProjectId: string | null = null;
      let projectIgnorePaths: string[] | null = null;
      if (parsed.data.projectId) {
        const [proj] = await db
          .select({ id: projects.id, repoUrl: projects.repoUrl, ignorePaths: projects.ignorePaths })
          .from(projects)
          .where(eq(projects.id, parsed.data.projectId))
          .limit(1);
        const access = proj ? await getProjectAccess(db, proj.id, request.user) : null;
        if (!proj || !access) {
          return reply.code(400).send({ error: 'Selected project not found' });
        }
        const denied = denyRole(access.role, 'editor', 'Selected project not found');
        if (denied) {
          return reply.code(denied.code).send(denied.body);
        }
        if (repoUrlMatchKey(proj.repoUrl) !== repoUrlMatchKey(safeRepoUrl)) {
          return reply.code(400).send({
            error: 'Repository URL does not match the selected project',
          });
        }
        resolvedProjectId = proj.id;
        projectIgnorePaths = proj.ignorePaths ?? null;
      } else {
        // Attach to the user's existing project for this repo, or create one automatically
        const project = await ensureProjectForRepo(db, request.user.id, {
          repoUrl: safeRepoUrl,
          branch,
          credentialId: parsed.data.credentialId ?? null,
        });
        resolvedProjectId = project.id;
        projectIgnorePaths = project.ignorePaths ?? null;
      }

      // An explicit list (even empty) on the request wins; otherwise inherit the project default
      const effectiveIgnorePaths =
        requestedIgnorePaths !== undefined ? requestedIgnorePaths : projectIgnorePaths;

      const created = await insertScan(db, {
        projectId: resolvedProjectId,
        repoUrl: safeRepoUrl,
        branch: parsed.data.branch.trim(),
        templateId: parsed.data.templateId ?? null,
        yamlOverride: parsed.data.yamlOverride ?? null,
        credentialId: parsed.data.credentialId ?? null,
        ignorePaths: effectiveIgnorePaths,
        createdBy: request.user.id,
      });

      await queueService.enqueueScan(created.id);

      return reply.code(201).send({ scan: created });
    },
  );

  app.get(
    '/api/scans',
    { preHandler: authenticate },
    async (request, reply) => {
      const rows = await db
        .select()
        .from(scans)
        .where(visibleScans(db, request.user))
        .orderBy(desc(scans.createdAt))
        .limit(100);
      return reply.send({ scans: rows });
    },
  );

  app.get(
    '/api/scans/:id',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid scan ID' });
      }

      const [scan] = await db
        .select()
        .from(scans)
        .where(eq(scans.id, params.data.id))
        .limit(1);

      const role = scan ? await getScanRole(db, scan, request.user) : null;
      const denied = denyRole(role, 'viewer', 'Scan not found');
      if (denied || !scan) {
        return reply.code(denied?.code ?? 404).send(denied?.body ?? { error: 'Scan not found' });
      }

      const [jobs, findings] = await Promise.all([
        db
          .select()
          .from(scanJobs)
          .where(eq(scanJobs.scanId, scan.id))
          .orderBy(asc(scanJobs.jobOrder), asc(scanJobs.stage), asc(scanJobs.jobName)),
        db.select().from(scanFindings).where(eq(scanFindings.scanId, scan.id)),
      ]);

      return reply.send({
        scan,
        jobs,
        findings,
        viewer: { role, startedByViewer: scan.createdBy === request.user.id },
      });
    },
  );

  app.get(
    '/api/scans/:id/comparison',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid scan ID' });
      }
      const [scan] = await db.select().from(scans).where(eq(scans.id, params.data.id)).limit(1);
      const role = scan ? await getScanRole(db, scan, request.user) : null;
      const denied = denyRole(role, 'viewer', 'Scan not found');
      if (denied || !scan) {
        return reply.code(denied?.code ?? 404).send(denied?.body ?? { error: 'Scan not found' });
      }
      const comparison = await compareWithPrevious(db, scan);
      if (!comparison) {
        return reply.send({ comparison: null });
      }
      // The new findings are already on the page; their status is in `statuses`
      const { added: _added, ...rest } = comparison;
      return reply.send({ comparison: rest });
    },
  );

  app.post(
    '/api/scans/:id/cancel',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid scan ID' });
      }

      const [scan] = await db
        .select()
        .from(scans)
        .where(eq(scans.id, params.data.id))
        .limit(1);

      const denied = denyRole(
        scan ? await getScanRole(db, scan, request.user) : null,
        'editor',
        'Scan not found',
      );
      if (denied || !scan) {
        return reply.code(denied?.code ?? 404).send(denied?.body ?? { error: 'Scan not found' });
      }

      if (scan.status === 'completed' || scan.status === 'cancelled') {
        return reply.code(409).send({
          error: `Scan cannot be cancelled from status '${scan.status}'`,
        });
      }

      const [updated] = await db
        .update(scans)
        .set({
          status: 'cancelled',
          finishedAt: new Date(),
        })
        .where(eq(scans.id, scan.id))
        .returning();

      await queueService.cancelScanJob(scan.id);

      return reply.send({ scan: updated });
    },
  );

  app.post(
    '/api/scans/:id/retry-dojo',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid scan ID' });
      }

      const [scan] = await db
        .select()
        .from(scans)
        .where(eq(scans.id, params.data.id))
        .limit(1);

      const denied = denyRole(
        scan ? await getScanRole(db, scan, request.user) : null,
        'editor',
        'Scan not found',
      );
      if (denied || !scan) {
        return reply.code(denied?.code ?? 404).send(denied?.body ?? { error: 'Scan not found' });
      }

      await queueService.enqueueRetryDojo(scan.id);

      return reply.code(202).send({ queued: true, scanId: scan.id });
    },
  );

  app.get(
    '/api/scans/:id/logs/stream',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid scan ID' });
      }

      const [scan] = await db
        .select({
          id: scans.id,
          status: scans.status,
          createdBy: scans.createdBy,
          projectId: scans.projectId,
        })
        .from(scans)
        .where(eq(scans.id, params.data.id))
        .limit(1);

      const denied = denyRole(
        scan ? await getScanRole(db, scan, request.user) : null,
        'viewer',
        'Scan not found',
      );
      if (denied || !scan) {
        return reply.code(denied?.code ?? 404).send(denied?.body ?? { error: 'Scan not found' });
      }

      reply.hijack();
      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        ...buildSseCorsHeaders(request.headers.origin),
      });

      let cleanedUp = false;
      let unsubscribe: (() => Promise<void>) | undefined;
      let heartbeat: NodeJS.Timeout | undefined;

      const cleanup = async () => {
        if (cleanedUp) {
          return;
        }
        cleanedUp = true;
        if (heartbeat) {
          clearInterval(heartbeat);
          heartbeat = undefined;
        }
        if (unsubscribe) {
          const fn = unsubscribe;
          unsubscribe = undefined;
          await fn().catch(() => {});
        }
        if (!reply.raw.writableEnded) {
          reply.raw.end();
        }
      };

      // Register close listeners BEFORE awaiting Redis subscribe to avoid leaking
      // subscribers and heartbeat timers when the client disconnects mid-handshake.
      request.raw.on('close', () => {
        void cleanup();
      });
      reply.raw.on('close', () => {
        void cleanup();
      });

      reply.raw.write(
        `event: connected\ndata: ${JSON.stringify({ scanId: scan.id, status: scan.status })}\n\n`,
      );

      let unsub: () => Promise<void>;
      try {
        unsub = await queueService.subscribeScanLogs(
          scan.id,
          (message) => {
            if (!cleanedUp && !reply.raw.writableEnded) {
              reply.raw.write(`data: ${message}\n\n`);
            }
          },
        );
      } catch {
        await cleanup();
        return;
      }

      if (cleanedUp || request.raw.destroyed || reply.raw.writableEnded) {
        await unsub().catch(() => {});
        await cleanup();
        return;
      }

      unsubscribe = unsub;
      heartbeat = setInterval(() => {
        if (cleanedUp || reply.raw.writableEnded) {
          void cleanup();
          return;
        }
        reply.raw.write(': heartbeat\n\n');
        // Membership can end while the stream is open
        void getScanRole(db, scan, request.user)
          .then((role) => (role ? undefined : cleanup()))
          .catch(() => cleanup());
      }, 15_000);
    },
  );

  app.get(
    '/api/scans/:id/jobs/:jobName/logs',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = jobLogParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid scan ID or job name' });
      }

      const [scan] = await db
        .select({ id: scans.id, createdBy: scans.createdBy, projectId: scans.projectId })
        .from(scans)
        .where(eq(scans.id, params.data.id))
        .limit(1);

      const denied = denyRole(
        scan ? await getScanRole(db, scan, request.user) : null,
        'viewer',
        'Scan not found',
      );
      if (denied || !scan) {
        return reply.code(denied?.code ?? 404).send(denied?.body ?? { error: 'Scan not found' });
      }

      const [job] = await db
        .select({
          jobName: scanJobs.jobName,
          status: scanJobs.status,
          exitCode: scanJobs.exitCode,
        })
        .from(scanJobs)
        .where(
          and(
            eq(scanJobs.scanId, params.data.id),
            eq(scanJobs.jobName, params.data.jobName),
          ),
        )
        .limit(1);

      if (!job) {
        return reply.code(404).send({ error: 'Scan job not found' });
      }

      const artifactsDir = resolve(process.env.ARTIFACTS_DIR ?? '/app/artifacts');
      const logPath = resolve(
        join(artifactsDir, params.data.id, 'logs', `${sanitizeFileSegment(job.jobName)}.log`),
      );
      if (!logPath.startsWith(`${artifactsDir}/`) && !logPath.startsWith(`${artifactsDir}\\`)) {
        return reply.code(400).send({ error: 'Invalid log path' });
      }

      try {
        const raw = await readFile(logPath, 'utf8');
        const truncated = raw.length > MAX_LOG_BYTES;
        const log = truncated ? raw.slice(-MAX_LOG_BYTES) : raw;
        return reply.send({
          jobName: job.jobName,
          status: job.status,
          exitCode: job.exitCode,
          log,
          truncated,
        });
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
          return reply.send({
            jobName: job.jobName,
            status: job.status,
            exitCode: job.exitCode,
            log: '',
            truncated: false,
          });
        }
        throw err;
      }
    },
  );
}
