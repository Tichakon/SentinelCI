import type { FastifyInstance } from 'fastify';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
  credentials,
  decryptSecret,
  parseGitPatPayload,
  projectMembers,
  projects,
  repoUrlMatchKey,
  type Database,
} from '@scanner/db';
import { SCANNING_ROLES } from '../services/project-access.js';
import { authenticate, canAccessOwnedResource } from './auth.js';
import {
  listRemoteBranches,
  parseCredentialForGit,
  validateGitUrl,
} from '../services/git-sync.js';
import { fetchProviderRepos } from '../services/git-provider.js';

const branchesQuerySchema = z.object({
  repoUrl: z.string().min(1).max(2048),
  credentialId: z
    .union([z.string().uuid(), z.literal('')])
    .optional(),
});

const providerReposSchema = z.object({
  provider: z.enum(['github', 'gitlab']),
  baseUrl: z.string().trim().max(500).optional().nullable(),
  credentialId: z.string().uuid(),
  search: z.string().trim().max(120).optional(),
  page: z.number().int().min(1).max(100).optional().default(1),
  perPage: z.number().int().min(1).max(100).optional().default(50),
  fetchAll: z.boolean().optional().default(false),
});

export async function registerGitRoutes(
  app: FastifyInstance,
  db: Database,
  masterEncryptionKey: string,
): Promise<void> {
  app.get(
    '/api/git/branches',
    { preHandler: authenticate },
    async (request, reply) => {
      const parsed = branchesQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid input' });
      }

      try {
        validateGitUrl(parsed.data.repoUrl);
      } catch (err) {
        return reply.code(400).send({
          error: err instanceof Error ? err.message : 'Invalid Git URL',
        });
      }

      let gitCreds;
      if (parsed.data.credentialId) {
        const [cred] = await db
          .select()
          .from(credentials)
          .where(eq(credentials.id, parsed.data.credentialId))
          .limit(1);
        if (!cred || !canAccessOwnedResource(cred.createdBy, request.user)) {
          return reply.code(404).send({ error: 'Selected credential not found' });
        }
        const decrypted = decryptSecret(cred.encryptedPayload, masterEncryptionKey);
        gitCreds = parseCredentialForGit(cred.type, decrypted);
      }

      try {
        const branches = await listRemoteBranches({
          gitUrl: parsed.data.repoUrl,
          credentials: gitCreds,
        });
        return reply.send({ branches });
      } catch (err) {
        return reply.code(502).send({
          error: err instanceof Error ? err.message : 'Failed to list branches',
        });
      }
    },
  );

  app.post(
    '/api/git/provider-repos',
    { preHandler: authenticate },
    async (request, reply) => {
      const parsed = providerReposSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: 'Invalid input', details: parsed.error.flatten() });
      }

      const [cred] = await db
        .select()
        .from(credentials)
        .where(eq(credentials.id, parsed.data.credentialId))
        .limit(1);

      if (!cred || !canAccessOwnedResource(cred.createdBy, request.user)) {
        return reply.code(404).send({ error: 'ไม่พบ Credential ที่เลือก' });
      }

      if (cred.type !== 'git_pat') {
        return reply
          .code(400)
          .send({ error: 'กรุณาเลือก Credential ประเภท Personal Access Token (git_pat)' });
      }

      let token: string;
      try {
        const decrypted = decryptSecret(cred.encryptedPayload, masterEncryptionKey);
        const parsedPat = parseGitPatPayload(decrypted);
        if (!parsedPat?.token) {
          return reply.code(400).send({ error: 'รูปแบบ Personal Access Token ไม่ถูกต้อง' });
        }
        token = parsedPat.token;
      } catch {
        return reply.code(400).send({ error: 'ไม่สามารถถอดรหัส Personal Access Token ได้' });
      }

      try {
        const result = await fetchProviderRepos({
          provider: parsed.data.provider,
          baseUrl: parsed.data.baseUrl,
          token,
          search: parsed.data.search,
          page: parsed.data.page,
          perPage: parsed.data.perPage,
          fetchAll: parsed.data.fetchAll,
        });

        const existingProjects = await db
          .select({ repoUrl: projects.repoUrl })
          .from(projects)
          .innerJoin(projectMembers, eq(projectMembers.projectId, projects.id))
          .where(
            and(
              eq(projectMembers.userId, request.user.id),
              inArray(projectMembers.role, SCANNING_ROLES),
            ),
          );

        const existingKeys = new Set<string>();
        for (const p of existingProjects) {
          try {
            existingKeys.add(repoUrlMatchKey(p.repoUrl));
          } catch {
            // ignore malformed
          }
        }

        const reposWithStatus = result.repos.map((repo) => {
          let alreadyImported = false;
          try {
            alreadyImported = existingKeys.has(repoUrlMatchKey(repo.cloneUrl));
          } catch {
            alreadyImported = false;
          }
          return { ...repo, alreadyImported };
        });

        return reply.send({
          repos: reposWithStatus,
          page: result.page,
          perPage: result.perPage,
          hasMore: result.hasMore,
          truncated: result.truncated,
        });
      } catch (err) {
        return reply.code(502).send({
          error: err instanceof Error ? err.message : 'ไม่สามารถดึงรายการ Repository ได้',
        });
      }
    },
  );
}
