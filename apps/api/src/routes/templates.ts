import type { FastifyInstance } from 'fastify';
import { desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
  credentials,
  decryptSecret,
  systemPolicies,
  templates,
  templateSources,
  type Database,
} from '@scanner/db';
import {
  parseGitLabCI,
  validatePipelinePolicy,
  type SecurityPolicy,
} from '@scanner/pipeline-core';
import { authenticate, canAccessOwnedResource, requireAdmin } from './auth.js';
import {
  parseCredentialForGit,
  syncTemplatesFromGit,
  validateGitUrl,
  type GitSyncCredentials,
} from '../services/git-sync.js';

const createSourceSchema = z.object({
  name: z.string().min(1).max(120),
  gitUrl: z.string().min(1),
  branch: z.string().min(1).max(120).default('main'),
  credentialId: z.string().uuid().optional().nullable(),
});

const updateSourceSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  gitUrl: z.string().min(1).optional(),
  branch: z.string().min(1).max(120).optional(),
  credentialId: z.string().uuid().optional().nullable(),
});

const deleteSourceQuerySchema = z.object({
  deleteTemplates: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

const createTemplateSchema = z.object({
  folderPath: z.string().min(1).max(255).default('/'),
  name: z.string().min(1).max(120),
  yamlContent: z.string().min(1),
});

const updateTemplateSchema = z.object({
  folderPath: z.string().min(1).max(255).optional(),
  name: z.string().min(1).max(120).optional(),
  yamlContent: z.string().min(1).optional(),
});

const validateTemplateSchema = z.object({
  yamlContent: z.string().min(1),
});

const idParamSchema = z.object({
  id: z.string().uuid(),
});

export async function registerTemplateRoutes(
  app: FastifyInstance,
  db: Database,
  masterEncryptionKey: string,
): Promise<void> {
  app.get(
    '/api/template-sources',
    { preHandler: authenticate },
    async (_request, reply) => {
      const rows = await db
        .select()
        .from(templateSources)
        .orderBy(desc(templateSources.createdAt));
      return reply.send({ sources: rows });
    },
  );

  app.post(
    '/api/template-sources',
    { preHandler: requireAdmin },
    async (request, reply) => {
      const parsed = createSourceSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: 'Invalid input', details: parsed.error.flatten() });
      }

      let safeGitUrl: string;
      try {
        safeGitUrl = validateGitUrl(parsed.data.gitUrl);
      } catch (err) {
        return reply.code(400).send({
          error: err instanceof Error ? err.message : 'Invalid Git URL',
        });
      }

      if (parsed.data.credentialId) {
        const [cred] = await db
          .select({ id: credentials.id, createdBy: credentials.createdBy })
          .from(credentials)
          .where(eq(credentials.id, parsed.data.credentialId))
          .limit(1);
        if (!cred || !canAccessOwnedResource(cred.createdBy, request.user)) {
          return reply.code(404).send({ error: 'Selected credential not found' });
        }
      }

      const [created] = await db
        .insert(templateSources)
        .values({
          name: parsed.data.name.trim(),
          gitUrl: safeGitUrl,
          branch: parsed.data.branch.trim(),
          credentialId: parsed.data.credentialId ?? null,
        })
        .returning();

      return reply.code(201).send({ source: created });
    },
  );

  app.put(
    '/api/template-sources/:id',
    { preHandler: requireAdmin },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid template source ID' });
      }

      const parsed = updateSourceSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: 'Invalid input', details: parsed.error.flatten() });
      }

      const [existing] = await db
        .select()
        .from(templateSources)
        .where(eq(templateSources.id, params.data.id))
        .limit(1);

      if (!existing) {
        return reply.code(404).send({ error: 'Template source not found' });
      }

      let safeGitUrl = existing.gitUrl;
      if (parsed.data.gitUrl !== undefined) {
        try {
          safeGitUrl = validateGitUrl(parsed.data.gitUrl);
        } catch (err) {
          return reply.code(400).send({
            error: err instanceof Error ? err.message : 'Invalid Git URL',
          });
        }
      }

      if (parsed.data.credentialId) {
        const [cred] = await db
          .select({ id: credentials.id, createdBy: credentials.createdBy })
          .from(credentials)
          .where(eq(credentials.id, parsed.data.credentialId))
          .limit(1);
        if (!cred || !canAccessOwnedResource(cred.createdBy, request.user)) {
          return reply.code(404).send({ error: 'Selected credential not found' });
        }
      }

      const [updated] = await db
        .update(templateSources)
        .set({
          name: parsed.data.name?.trim() ?? existing.name,
          gitUrl: safeGitUrl,
          branch: parsed.data.branch?.trim() ?? existing.branch,
          credentialId:
            parsed.data.credentialId !== undefined
              ? parsed.data.credentialId
              : existing.credentialId,
        })
        .where(eq(templateSources.id, params.data.id))
        .returning();

      return reply.send({ source: updated });
    },
  );

  app.delete(
    '/api/template-sources/:id',
    { preHandler: requireAdmin },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid template source ID' });
      }

      const query = deleteSourceQuerySchema.safeParse(request.query ?? {});
      if (!query.success) {
        return reply.code(400).send({ error: 'Invalid query parameters' });
      }

      const [existing] = await db
        .select()
        .from(templateSources)
        .where(eq(templateSources.id, params.data.id))
        .limit(1);

      if (!existing) {
        return reply.code(404).send({ error: 'Template source not found' });
      }

      let deletedTemplatesCount = 0;
      if (query.data.deleteTemplates) {
        const removed = await db
          .delete(templates)
          .where(eq(templates.sourceId, params.data.id))
          .returning({ id: templates.id });
        deletedTemplatesCount = removed.length;
      }

      await db
        .delete(templateSources)
        .where(eq(templateSources.id, params.data.id));

      return reply.send({ deleted: true, deletedTemplatesCount });
    },
  );

  app.post(
    '/api/template-sources/:id/sync',
    { preHandler: requireAdmin },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid template source ID' });
      }

      const [source] = await db
        .select()
        .from(templateSources)
        .where(eq(templateSources.id, params.data.id))
        .limit(1);

      if (!source) {
        return reply.code(404).send({ error: 'Template source not found' });
      }

      let gitCreds: GitSyncCredentials | undefined;
      if (source.credentialId) {
        const [cred] = await db
          .select()
          .from(credentials)
          .where(eq(credentials.id, source.credentialId))
          .limit(1);

        if (cred) {
          const decrypted = decryptSecret(
            cred.encryptedPayload,
            masterEncryptionKey,
          );
          gitCreds = parseCredentialForGit(cred.type, decrypted);
        }
      }

      let syncResult: Awaited<ReturnType<typeof syncTemplatesFromGit>>;
      try {
        syncResult = await syncTemplatesFromGit({
          gitUrl: source.gitUrl,
          branch: source.branch,
          credentials: gitCreds,
        });
      } catch (err) {
        return reply.code(502).send({
          error: 'Failed to sync template repository',
          details: err instanceof Error ? err.message : String(err),
        });
      }

      const now = new Date();
      const { syncedTemplates, updatedSource } = await db.transaction(async (tx) => {
        const existingRows = await tx
          .select()
          .from(templates)
          .where(eq(templates.sourceId, source.id));

        const existingByKey = new Map<string, (typeof existingRows)[number]>();
        for (const row of existingRows) {
          existingByKey.set(`${row.folderPath}\0${row.name}`, row);
        }

        const matchedIds = new Set<string>();
        const upserted: Array<(typeof existingRows)[number]> = [];
        const toInsert: Array<{
          sourceId: string;
          folderPath: string;
          name: string;
          yamlContent: string;
          commitSha: string;
          updatedAt: Date;
        }> = [];

        for (const file of syncResult.files) {
          const key = `${file.folderPath}\0${file.name}`;
          const existing = existingByKey.get(key);
          if (existing) {
            matchedIds.add(existing.id);
            const [updated] = await tx
              .update(templates)
              .set({
                yamlContent: file.yamlContent,
                commitSha: file.commitSha,
                updatedAt: now,
              })
              .where(eq(templates.id, existing.id))
              .returning();
            if (updated) {
              upserted.push(updated);
            }
          } else {
            toInsert.push({
              sourceId: source.id,
              folderPath: file.folderPath,
              name: file.name,
              yamlContent: file.yamlContent,
              commitSha: file.commitSha,
              updatedAt: now,
            });
          }
        }

        if (toInsert.length > 0) {
          const insertedRows = await tx
            .insert(templates)
            .values(toInsert)
            .returning();
          upserted.push(...insertedRows);
        }

        const staleIds = existingRows
          .filter((row) => !matchedIds.has(row.id))
          .map((row) => row.id);
        if (staleIds.length > 0) {
          await tx.delete(templates).where(inArray(templates.id, staleIds));
        }

        const [sourceRow] = await tx
          .update(templateSources)
          .set({
            lastCommitSha: syncResult.commitSha,
            lastSyncedAt: now,
          })
          .where(eq(templateSources.id, source.id))
          .returning();

        return { syncedTemplates: upserted, updatedSource: sourceRow };
      });

      return reply.send({
        source: updatedSource,
        syncedCount: syncedTemplates.length,
        templates: syncedTemplates,
      });
    },
  );

  app.get(
    '/api/templates',
    { preHandler: authenticate },
    async (_request, reply) => {
      const rows = await db
        .select()
        .from(templates)
        .orderBy(desc(templates.updatedAt));
      return reply.send({ templates: rows });
    },
  );

  app.post(
    '/api/templates',
    { preHandler: requireAdmin },
    async (request, reply) => {
      const parsed = createTemplateSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: 'Invalid input', details: parsed.error.flatten() });
      }

      const [created] = await db
        .insert(templates)
        .values({
          folderPath: parsed.data.folderPath.trim(),
          name: parsed.data.name.trim(),
          yamlContent: parsed.data.yamlContent,
        })
        .returning();

      return reply.code(201).send({ template: created });
    },
  );

  app.put(
    '/api/templates/:id',
    { preHandler: requireAdmin },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid template ID' });
      }

      const parsed = updateTemplateSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: 'Invalid input', details: parsed.error.flatten() });
      }

      const [existing] = await db
        .select()
        .from(templates)
        .where(eq(templates.id, params.data.id))
        .limit(1);

      if (!existing) {
        return reply.code(404).send({ error: 'Template not found' });
      }

      const [updated] = await db
        .update(templates)
        .set({
          folderPath: parsed.data.folderPath?.trim() ?? existing.folderPath,
          name: parsed.data.name?.trim() ?? existing.name,
          yamlContent: parsed.data.yamlContent ?? existing.yamlContent,
          updatedAt: new Date(),
        })
        .where(eq(templates.id, params.data.id))
        .returning();

      return reply.send({ template: updated });
    },
  );

  app.delete(
    '/api/templates/:id',
    { preHandler: requireAdmin },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid template ID' });
      }

      const [existing] = await db
        .select()
        .from(templates)
        .where(eq(templates.id, params.data.id))
        .limit(1);

      if (!existing) {
        return reply.code(404).send({ error: 'Template not found' });
      }

      await db.delete(templates).where(eq(templates.id, params.data.id));

      return reply.send({ deleted: true });
    },
  );

  app.post(
    '/api/templates/validate',
    { preHandler: authenticate },
    async (request, reply) => {
      const parsed = validateTemplateSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: 'Invalid input', details: parsed.error.flatten() });
      }

      let pipeline: ReturnType<typeof parseGitLabCI>;
      try {
        pipeline = parseGitLabCI(parsed.data.yamlContent);
      } catch (err) {
        return reply.code(400).send({
          valid: false,
          error: err instanceof Error ? err.message : 'Failed to parse GitLab CI YAML',
        });
      }

      const [sysPolicy] = await db
        .select()
        .from(systemPolicies)
        .where(eq(systemPolicies.key, 'default'))
        .limit(1);

      const policy: SecurityPolicy = {
        imageAllowlist: sysPolicy?.imageAllowlist ?? [],
        maxJobTimeoutSec: sysPolicy?.resourceLimits?.timeoutSeconds ?? 3600,
        allowPrivileged: false,
      };

      const policyResult = validatePipelinePolicy(pipeline, policy);

      return reply.send({
        valid: policyResult.allowed,
        pipeline: {
          stages: pipeline.stages,
          jobCount: pipeline.jobs.length,
          jobs: pipeline.jobs.map((j) => ({
            name: j.name,
            stage: j.stage,
            image: j.image?.name,
          })),
          warnings: pipeline.warnings,
        },
        policy: policyResult,
      });
    },
  );
}
