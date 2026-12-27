import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { scans, type Database } from '@scanner/db';
import { getScanRole } from '../services/project-access.js';
import { authenticate } from './auth.js';
import {
  buildArtifactResponseHeaders,
  isPreviewableArtifact,
  listScanArtifacts,
  resolveScanArtifactFile,
} from '../services/scan-artifacts.js';

const DAY_MS = 24 * 60 * 60 * 1000;

function artifactRetentionDays(): number {
  const raw = process.env.ARTIFACT_RETENTION_DAYS;
  if (!raw || raw.trim() === '') return 0;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

const idParamSchema = z.object({
  id: z.string().uuid(),
});

const artifactFileQuerySchema = z.object({
  path: z.string().min(1).max(1024),
  mode: z.enum(['download', 'preview']).default('download'),
});

function artifactsRoot(): string {
  return resolve(process.env.ARTIFACTS_DIR ?? '/app/artifacts');
}

export async function registerScanArtifactRoutes(
  app: FastifyInstance,
  db: Database,
): Promise<void> {
  app.get(
    '/api/scans/:id/artifacts',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid scan ID' });
      }

      const [scan] = await db
        .select({
          id: scans.id,
          createdBy: scans.createdBy,
          projectId: scans.projectId,
          status: scans.status,
          finishedAt: scans.finishedAt,
          createdAt: scans.createdAt,
        })
        .from(scans)
        .where(eq(scans.id, params.data.id))
        .limit(1);
      if (!scan || !(await getScanRole(db, scan, request.user))) {
        return reply.code(404).send({ error: 'Scan not found' });
      }

      const root = artifactsRoot();
      const artifacts = await listScanArtifacts(root, scan.id);
      const retentionDays = artifactRetentionDays();
      let retentionExpired = false;
      if (
        artifacts.length === 0 &&
        retentionDays > 0 &&
        scan.status !== 'queued' &&
        scan.status !== 'running'
      ) {
        const refMs = (scan.finishedAt ?? scan.createdAt).getTime();
        if (Date.now() - refMs >= retentionDays * DAY_MS) {
          let dirExists = false;
          try {
            await stat(join(root, scan.id));
            dirExists = true;
          } catch {
            dirExists = false;
          }
          if (!dirExists) {
            retentionExpired = true;
          }
        }
      }

      return reply.send({
        scanId: scan.id,
        artifacts,
        retentionExpired,
        retentionDays: retentionDays > 0 ? retentionDays : null,
      });
    },
  );

  app.get(
    '/api/scans/:id/artifacts/file',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid scan ID' });
      }

      const query = artifactFileQuerySchema.safeParse(request.query);
      if (!query.success) {
        return reply.code(400).send({ error: 'Invalid artifact request' });
      }

      const [scan] = await db
        .select({ id: scans.id, createdBy: scans.createdBy, projectId: scans.projectId })
        .from(scans)
        .where(eq(scans.id, params.data.id))
        .limit(1);
      if (!scan || !(await getScanRole(db, scan, request.user))) {
        return reply.code(404).send({ error: 'Scan not found' });
      }

      const resolved = await resolveScanArtifactFile(
        artifactsRoot(),
        scan.id,
        query.data.path,
      );
      if (!resolved.ok) {
        return reply.code(resolved.status).send({ error: resolved.error });
      }

      if (query.data.mode === 'preview' && !isPreviewableArtifact(resolved.name)) {
        return reply
          .code(400)
          .send({ error: 'Preview is only available for .html or .htm files' });
      }

      reply.headers({
        ...buildArtifactResponseHeaders(resolved.name, query.data.mode),
        'Content-Length': String(resolved.sizeBytes),
      });
      return reply.send(createReadStream(resolved.absolutePath));
    },
  );
}
