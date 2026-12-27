import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import {
  credentials,
  credentialShares,
  decryptSecret,
  encryptSecret,
  normalizeCredentialPayload,
  parseGitPatPayload,
  parseGitSshPayload,
  parseScannerSecretPayload,
  projects,
  projectScannerSecrets,
  systemPolicies,
  templateSources,
  users,
  validateCredentialPayload,
  type CredentialType,
  type Database,
} from '@scanner/db';
import { authenticate, canAccessOwnedResource, isAdmin, requireAdmin } from './auth.js';
import { validateGitUrl } from '../services/git-sync.js';
import {
  assertNoRedirectResponse,
  assertSafeDnsResolution,
  validateSafeHttpUrl,
  type DnsLookupImpl,
} from '../services/url-safety.js';

const execFileAsync = promisify(execFile);

const credentialTypeEnum = z.enum(['git_pat', 'git_ssh', 'scanner_secret']);

const optionalDateSchema = z
  .union([z.string().datetime({ offset: true }), z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.null()])
  .optional();

const createCredentialSchema = z.object({
  name: z.string().min(1).max(120),
  type: credentialTypeEnum,
  description: z.string().max(500).optional().nullable(),
  expiresAt: optionalDateSchema,
  payload: z.union([z.string().min(1), z.record(z.string(), z.unknown())]),
});

const updateCredentialSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(500).optional().nullable(),
  expiresAt: optionalDateSchema,
  payload: z.union([z.string().min(1), z.record(z.string(), z.unknown())]).optional(),
});

const testCredentialSchema = z.object({
  credentialId: z.string().uuid().optional(),
  type: credentialTypeEnum.optional(),
  payload: z.union([z.string().min(1), z.record(z.string(), z.unknown())]).optional(),
  testUrl: z.string().max(500).optional(),
});

const idParamSchema = z.object({
  id: z.string().uuid(),
});

export interface CredentialUsageItem {
  kind: 'template_source' | 'defectdojo' | 'project' | 'share';
  id: string;
  label: string;
}

function parseOptionalExpiresAt(input: string | null | undefined): Date | null | undefined {
  if (input === undefined) {
    return undefined;
  }
  if (input === null || input.trim() === '') {
    return null;
  }
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(input) ? `${input}T23:59:59.000Z` : input;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date;
}

function maskSecrets(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) {
    if (!s || s.length < 3) continue;
    out = out.split(s).join('[MASKED]').split(encodeURIComponent(s)).join('[MASKED]');
  }
  return out;
}

async function buildUsageMap(db: Database): Promise<Map<string, CredentialUsageItem[]>> {
  const usageMap = new Map<string, CredentialUsageItem[]>();

  const sources = await db
    .select({
      id: templateSources.id,
      name: templateSources.name,
      credentialId: templateSources.credentialId,
    })
    .from(templateSources);

  for (const src of sources) {
    if (!src.credentialId) continue;
    const list = usageMap.get(src.credentialId) ?? [];
    list.push({
      kind: 'template_source',
      id: src.id,
      label: `Template Source: ${src.name}`,
    });
    usageMap.set(src.credentialId, list);
  }

  const policies = await db
    .select({
      id: systemPolicies.id,
      defectdojoConfig: systemPolicies.defectdojoConfig,
    })
    .from(systemPolicies);

  for (const pol of policies) {
    const credId = pol.defectdojoConfig?.credentialId;
    if (!credId) continue;
    const list = usageMap.get(credId) ?? [];
    list.push({
      kind: 'defectdojo',
      id: pol.id,
      label: 'DefectDojo Integration',
    });
    usageMap.set(credId, list);
  }

  const [boundProjects, shares] = await Promise.all([
    db
      .select({
        id: projects.id,
        name: projects.name,
        credentialId: projectScannerSecrets.credentialId,
      })
      .from(projectScannerSecrets)
      .innerJoin(projects, eq(projects.id, projectScannerSecrets.projectId)),
    db
      .select({ id: users.id, email: users.email, credentialId: credentialShares.credentialId })
      .from(credentialShares)
      .innerJoin(users, eq(users.id, credentialShares.userId)),
  ]);
  for (const p of boundProjects) {
    const list = usageMap.get(p.credentialId) ?? [];
    list.push({ kind: 'project', id: p.id, label: `โปรเจกต์: ${p.name}` });
    usageMap.set(p.credentialId, list);
  }
  for (const s of shares) {
    const list = usageMap.get(s.credentialId) ?? [];
    list.push({ kind: 'share', id: s.id, label: `แชร์ให้: ${s.email}` });
    usageMap.set(s.credentialId, list);
  }

  return usageMap;
}

export interface CredentialRoutesOptions {
  fetchImpl?: typeof fetch;
  lookupImpl?: DnsLookupImpl;
}

export async function registerCredentialRoutes(
  app: FastifyInstance,
  db: Database,
  masterEncryptionKey: string,
  options?: CredentialRoutesOptions,
): Promise<void> {
  const fetchFn = options?.fetchImpl ?? fetch;

  app.get(
    '/api/credentials',
    { preHandler: authenticate },
    async (request, reply) => {
      const credQuery = db
        .select({
          id: credentials.id,
          name: credentials.name,
          type: credentials.type,
          description: credentials.description,
          expiresAt: credentials.expiresAt,
          createdBy: credentials.createdBy,
          createdAt: credentials.createdAt,
          updatedAt: credentials.updatedAt,
        })
        .from(credentials);

      const [rawRows, usageMap] = await Promise.all([
        isAdmin(request.user)
          ? credQuery.orderBy(desc(credentials.createdAt))
          : credQuery
              .where(eq(credentials.createdBy, request.user.id))
              .orderBy(desc(credentials.createdAt)),
        buildUsageMap(db),
      ]);

      const rows = rawRows.filter((row) =>
        canAccessOwnedResource(row.createdBy, request.user),
      );

      const enriched = rows.map((row) => {
        const items = usageMap.get(row.id) ?? [];
        return {
          ...row,
          usage: {
            count: items.length,
            items,
          },
        };
      });

      return reply.send({ credentials: enriched });
    },
  );

  app.post(
    '/api/credentials',
    { preHandler: authenticate },
    async (request, reply) => {
      const parsed = createCredentialSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: 'Invalid input', details: parsed.error.flatten() });
      }

      const validation = validateCredentialPayload(
        parsed.data.type,
        parsed.data.payload,
      );
      if (!validation.valid) {
        return reply.code(400).send({ error: validation.error ?? 'Invalid credential payload' });
      }

      const plaintext = normalizeCredentialPayload(
        parsed.data.type,
        parsed.data.payload,
      );
      const encryptedPayload = encryptSecret(plaintext, masterEncryptionKey);
      const expiresAt = parseOptionalExpiresAt(parsed.data.expiresAt);
      const description = parsed.data.description?.trim() || null;

      const [created] = await db
        .insert(credentials)
        .values({
          name: parsed.data.name.trim(),
          type: parsed.data.type,
          description,
          encryptedPayload,
          expiresAt: expiresAt ?? null,
          createdBy: request.user.id,
        })
        .returning({
          id: credentials.id,
          name: credentials.name,
          type: credentials.type,
          description: credentials.description,
          expiresAt: credentials.expiresAt,
          createdBy: credentials.createdBy,
          createdAt: credentials.createdAt,
          updatedAt: credentials.updatedAt,
        });

      return reply.code(201).send({
        credential: {
          ...created,
          usage: { count: 0, items: [] },
        },
      });
    },
  );

  app.patch(
    '/api/credentials/:id',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid credential ID' });
      }

      const parsed = updateCredentialSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: 'Invalid input', details: parsed.error.flatten() });
      }

      const [existing] = await db
        .select()
        .from(credentials)
        .where(eq(credentials.id, params.data.id))
        .limit(1);

      if (!existing || !canAccessOwnedResource(existing.createdBy, request.user)) {
        return reply.code(404).send({ error: 'Credential not found' });
      }

      const updates: Partial<typeof credentials.$inferInsert> = {
        updatedAt: new Date(),
      };

      if (parsed.data.name !== undefined) {
        updates.name = parsed.data.name.trim();
      }
      if (parsed.data.description !== undefined) {
        updates.description = parsed.data.description?.trim() || null;
      }
      if (parsed.data.expiresAt !== undefined) {
        updates.expiresAt = parseOptionalExpiresAt(parsed.data.expiresAt) ?? null;
      }
      if (parsed.data.payload !== undefined) {
        const validation = validateCredentialPayload(
          existing.type,
          parsed.data.payload,
        );
        if (!validation.valid) {
          return reply
            .code(400)
            .send({ error: validation.error ?? 'Invalid credential payload' });
        }
        const plaintext = normalizeCredentialPayload(
          existing.type,
          parsed.data.payload,
        );
        updates.encryptedPayload = encryptSecret(plaintext, masterEncryptionKey);
      }

      const [updated] = await db
        .update(credentials)
        .set(updates)
        .where(eq(credentials.id, existing.id))
        .returning({
          id: credentials.id,
          name: credentials.name,
          type: credentials.type,
          description: credentials.description,
          expiresAt: credentials.expiresAt,
          createdBy: credentials.createdBy,
          createdAt: credentials.createdAt,
          updatedAt: credentials.updatedAt,
        });

      const usageMap = await buildUsageMap(db);
      const items = usageMap.get(updated.id) ?? [];

      return reply.send({
        credential: {
          ...updated,
          usage: {
            count: items.length,
            items,
          },
        },
      });
    },
  );

  app.post(
    '/api/credentials/test',
    { preHandler: authenticate },
    async (request, reply) => {
      const parsed = testCredentialSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: 'Invalid input', details: parsed.error.flatten() });
      }

      let credType: CredentialType;
      let plaintext: string;

      if (parsed.data.credentialId) {
        const [existing] = await db
          .select()
          .from(credentials)
          .where(eq(credentials.id, parsed.data.credentialId))
          .limit(1);

        if (!existing || !canAccessOwnedResource(existing.createdBy, request.user)) {
          return reply.code(404).send({ error: 'Credential not found' });
        }
        credType = existing.type;
        plaintext = decryptSecret(existing.encryptedPayload, masterEncryptionKey);
      } else if (parsed.data.type && parsed.data.payload !== undefined) {
        const validation = validateCredentialPayload(
          parsed.data.type,
          parsed.data.payload,
        );
        if (!validation.valid) {
          return reply.send({
            ok: false,
            message: validation.error ?? 'Invalid credential format',
          });
        }
        credType = parsed.data.type;
        plaintext = normalizeCredentialPayload(
          parsed.data.type,
          parsed.data.payload,
        );
      } else {
        return reply.code(400).send({
          error: 'Provide either credentialId or both type and payload',
        });
      }

      const testUrl = parsed.data.testUrl?.trim();

      if (credType === 'git_pat' || credType === 'git_ssh') {
        if (!testUrl) {
          return reply.send({
            ok: true,
            message:
              credType === 'git_ssh'
                ? 'รูปแบบ SSH Private Key ถูกต้อง (ระบุ Repository URL เพื่อทดสอบเชื่อมต่อจริง)'
                : 'รูปแบบ Git PAT ถูกต้อง (ระบุ Repository URL เพื่อทดสอบเชื่อมต่อจริง)',
          });
        }

        let safeUrl: string;
        try {
          safeUrl = validateGitUrl(testUrl);
          if (!options?.fetchImpl || options?.lookupImpl) {
            await assertSafeDnsResolution(
              new URL(safeUrl).hostname,
              options?.lookupImpl,
            );
          }
        } catch (err) {
          return reply.send({
            ok: false,
            message: err instanceof Error ? err.message : 'Invalid Git URL',
          });
        }

        const secretsToMask: string[] = [];
        const env: NodeJS.ProcessEnv = {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
        };
        let targetUrl = safeUrl;
        let workDir: string | undefined;

        try {
          if (credType === 'git_pat') {
            const pat = parseGitPatPayload(plaintext);
            if (!pat?.token) {
              return reply.send({ ok: false, message: 'ไม่พบค่า Token ใน Credential' });
            }
            secretsToMask.push(pat.token);
            const urlObj = new URL(safeUrl);
            if (urlObj.protocol === 'https:') {
              urlObj.username = encodeURIComponent(pat.username ?? 'oauth2');
              urlObj.password = encodeURIComponent(pat.token);
              targetUrl = urlObj.toString();
            }
          } else {
            const ssh = parseGitSshPayload(plaintext);
            if (!ssh?.privateKey) {
              return reply.send({ ok: false, message: 'ไม่พบ SSH Private Key' });
            }
            secretsToMask.push(ssh.privateKey);
            if (ssh.passphrase) secretsToMask.push(ssh.passphrase);
            workDir = await mkdtemp(join(tmpdir(), 'scanner-cred-test-'));
            const keyPath = join(workDir, 'id_key');
            await writeFile(keyPath, ssh.privateKey, { mode: 0o600 });
            env.GIT_SSH_COMMAND = `ssh -i "${keyPath}" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o BatchMode=yes`;
          }

          await execFileAsync('git', ['ls-remote', '--heads', targetUrl], {
            env,
            timeout: 12_000,
          });

          return reply.send({
            ok: true,
            message: 'เชื่อมต่อ Repository สำเร็จ',
          });
        } catch (err) {
          const rawMsg = err instanceof Error ? err.message : String(err);
          const safeMsg = maskSecrets(rawMsg, secretsToMask).slice(0, 240);
          return reply.send({
            ok: false,
            message: `เชื่อมต่อ Repository ไม่สำเร็จ: ${safeMsg}`,
          });
        } finally {
          if (workDir) {
            await rm(workDir, { recursive: true, force: true });
          }
        }
      }

      // scanner_secret
      const kv = parseScannerSecretPayload(plaintext);
      const keys = Object.keys(kv);
      if (keys.length === 0) {
        return reply.send({ ok: false, message: 'ไม่พบค่า Key–Value ใน Scanner Secret' });
      }

      if (testUrl) {
        let safeBaseUrl: string;
        try {
          safeBaseUrl = validateSafeHttpUrl(testUrl, 'API URL');
          if (!options?.fetchImpl || options?.lookupImpl) {
            await assertSafeDnsResolution(
              new URL(safeBaseUrl).hostname,
              options?.lookupImpl,
            );
          }
        } catch (err) {
          return reply.send({
            ok: false,
            message: err instanceof Error ? err.message : 'Invalid API URL',
          });
        }

        const apiToken = kv.apiToken || kv.DEFECTDOJO_API_TOKEN || kv.token;
        if (apiToken) {
          try {
            const res = await fetchFn(`${safeBaseUrl}/api/v2/users/?limit=1`, {
              headers: { Authorization: `Token ${apiToken}` },
              redirect: 'manual',
              signal: AbortSignal.timeout(8_000),
            });
            assertNoRedirectResponse(res);
            if (res.ok) {
              return reply.send({
                ok: true,
                message: 'เชื่อมต่อ API สำเร็จ (HTTP 200)',
              });
            }
            return reply.send({
              ok: false,
              message: `API ตอบกลับสถานะ HTTP ${res.status}`,
            });
          } catch (err) {
            const safeMsg = maskSecrets(
              err instanceof Error ? err.message : String(err),
              Object.values(kv),
            ).slice(0, 200);
            return reply.send({
              ok: false,
              message: `เชื่อมต่อ API ไม่สำเร็จ: ${safeMsg}`,
            });
          }
        }
      }

      return reply.send({
        ok: true,
        message: `รูปแบบถูกต้อง (${keys.length} key${keys.length > 1 ? 's' : ''}: ${keys.join(', ')})`,
      });
    },
  );

  // Credentials lose their owner when that user is deleted, and the worker injects ownerless
  // scanner secrets into no scan. An admin can take ownership to use them again.
  app.post(
    '/api/credentials/:id/claim',
    { preHandler: requireAdmin },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid credential ID' });
      }

      const [existing] = await db
        .select({ id: credentials.id, createdBy: credentials.createdBy })
        .from(credentials)
        .where(eq(credentials.id, params.data.id))
        .limit(1);
      if (!existing) {
        return reply.code(404).send({ error: 'Credential not found' });
      }

      const claimed =
        existing.createdBy === null
          ? await db
              .update(credentials)
              .set({ createdBy: request.user.id, updatedAt: new Date() })
              .where(and(eq(credentials.id, existing.id), isNull(credentials.createdBy)))
              .returning({ id: credentials.id })
          : [];
      if (claimed.length === 0) {
        return reply.code(409).send({ error: 'Credential already has an owner' });
      }

      return reply.send({ id: existing.id, createdBy: request.user.id });
    },
  );

  app.delete(
    '/api/credentials/:id',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid credential ID' });
      }

      const [existing] = await db
        .select({ id: credentials.id, createdBy: credentials.createdBy })
        .from(credentials)
        .where(eq(credentials.id, params.data.id))
        .limit(1);

      if (!existing || !canAccessOwnedResource(existing.createdBy, request.user)) {
        return reply.code(404).send({ error: 'Credential not found' });
      }

      const deleteWhere = isAdmin(request.user)
        ? eq(credentials.id, existing.id)
        : and(eq(credentials.id, existing.id), eq(credentials.createdBy, request.user.id));

      const deleted = await db
        .delete(credentials)
        .where(deleteWhere)
        .returning({ id: credentials.id });

      if (deleted.length === 0) {
        return reply.code(404).send({ error: 'Credential not found' });
      }

      // Unlink any system_policies.defectdojoConfig referencing the deleted credential
      const policies = await db
        .select({
          id: systemPolicies.id,
          defectdojoConfig: systemPolicies.defectdojoConfig,
        })
        .from(systemPolicies);

      for (const pol of policies) {
        if (pol.defectdojoConfig?.credentialId === existing.id) {
          const { credentialId: _removed, ...restConfig } = pol.defectdojoConfig;
          await db
            .update(systemPolicies)
            .set({
              defectdojoConfig: restConfig,
              updatedAt: new Date(),
            })
            .where(eq(systemPolicies.id, pol.id));
        }
      }

      return reply.code(204).send();
    },
  );
}
