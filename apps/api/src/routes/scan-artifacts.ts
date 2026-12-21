import { createReadStream } from 'node:fs';
import { resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { scans, type Database } from '@scanner/db';
import { authenticate, canAccessOwnedResource } from './auth.js';
import {
  buildArtifactResponseHeaders,
  isPreviewableArtifact,
  listScanArtifacts,
  resolveScanArtifactFile,
} from '../services/scan-artifacts.js';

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
        .select({ id: scans.id, createdBy: scans.createdBy })
        .from(scans)
        .where(eq(scans.id, params.data.id))
        .limit(1);
      if (!scan || !canAccessOwnedResource(scan.createdBy, request.user)) {
        return reply.code(404).send({ error: 'Scan not found' });
      }

      const artifacts = await listScanArtifacts(artifactsRoot(), scan.id);
      return reply.send({ scanId: scan.id, artifacts });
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
        .select({ id: scans.id, createdBy: scans.createdBy })
        .from(scans)
        .where(eq(scans.id, params.data.id))
        .limit(1);
      if (!scan || !canAccessOwnedResource(scan.createdBy, request.user)) {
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
