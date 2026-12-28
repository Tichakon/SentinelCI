import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { DEFAULT_TIMEZONE, systemPolicies, type Database } from '@scanner/db';
import { requireAdmin } from './auth.js';
import { timezoneSchema } from './scan-schedules.js';
import {
  syncEgressAllowlistFile,
  validateEgressAllowlist,
} from '../services/egress-allowlist.js';

const DEFAULT_POLICY_KEY = 'default';

export async function syncEgressAllowlistFromDb(
  db: Database,
  filePath: string,
  log?: { info: (obj: unknown, msg?: string) => void; error: (obj: unknown, msg?: string) => void },
): Promise<void> {
  if (!filePath) return;
  try {
    const [policy] = await db
      .select()
      .from(systemPolicies)
      .where(eq(systemPolicies.key, DEFAULT_POLICY_KEY))
      .limit(1);

    const domains = policy?.egressAllowlist ?? [];
    const result = await syncEgressAllowlistFile(filePath, domains);
    log?.info(
      { filePath: result.filePath, domainCount: result.domains.length },
      'Synced egress allowlist to Squid dynamic file',
    );
  } catch (err) {
    log?.error({ err, filePath }, 'Failed to sync egress allowlist file on startup');
  }
}

export const updatePolicySchema = z.object({
  defaultTimezone: timezoneSchema.optional(),
  imageAllowlist: z.array(z.string().min(1).max(512)).max(1000).optional(),
  egressAllowlist: z.array(z.string().min(1).max(512)).max(1000).optional(),
  resourceLimits: z
    .object({
      cpuLimit: z.number().positive().optional(),
      memoryMb: z.number().int().positive().optional(),
      timeoutSeconds: z.number().int().positive().optional(),
      maxConcurrentScans: z.number().int().positive().optional(),
    })
    .optional(),
  defectdojoConfig: z
    .object({
      url: z.string().url().optional(),
      productName: z.string().min(1).optional(),
      credentialId: z.string().uuid().optional(),
      enabled: z.boolean().optional(),
    })
    .optional(),
});

export async function registerSettingsRoutes(
  app: FastifyInstance,
  db: Database,
  egressAllowlistFile = '',
  workerConcurrency: number | null = null,
): Promise<void> {
  // The machine's own limit: a higher Max Concurrent has no effect
  const limits = { workerConcurrency };

  app.get(
    '/api/settings/policy',
    { preHandler: requireAdmin },
    async (_request, reply) => {
      const [policy] = await db
        .select()
        .from(systemPolicies)
        .where(eq(systemPolicies.key, DEFAULT_POLICY_KEY))
        .limit(1);

      if (!policy) {
        return reply.send({
          policy: {
            key: DEFAULT_POLICY_KEY,
            imageAllowlist: [],
            egressAllowlist: [],
            resourceLimits: {},
            defectdojoConfig: {},
            defaultTimezone: DEFAULT_TIMEZONE,
          },
          limits,
        });
      }

      return reply.send({ policy, limits });
    },
  );

  app.put(
    '/api/settings/policy',
    { preHandler: requireAdmin },
    async (request, reply) => {
      const parsed = updatePolicySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: 'Invalid policy input', details: parsed.error.flatten() });
      }

      let validatedEgressAllowlist: string[] | undefined;
      if (parsed.data.egressAllowlist !== undefined) {
        const validation = validateEgressAllowlist(parsed.data.egressAllowlist);
        if (!validation.ok) {
          const summary = validation.invalid
            .map((item) => `"${item.value}" (${item.error})`)
            .join(', ');
          return reply.code(400).send({
            error: `Invalid egress allowlist domain(s): ${summary}`,
            details: validation.invalid,
          });
        }
        validatedEgressAllowlist = validation.domains;
      }

      const [existing] = await db
        .select()
        .from(systemPolicies)
        .where(eq(systemPolicies.key, DEFAULT_POLICY_KEY))
        .limit(1);

      const nextValues = {
        imageAllowlist: parsed.data.imageAllowlist ?? existing?.imageAllowlist ?? [],
        egressAllowlist: validatedEgressAllowlist ?? existing?.egressAllowlist ?? [],
        resourceLimits: parsed.data.resourceLimits ?? existing?.resourceLimits ?? {},
        defectdojoConfig:
          parsed.data.defectdojoConfig ?? existing?.defectdojoConfig ?? {},
        defaultTimezone:
          parsed.data.defaultTimezone ?? existing?.defaultTimezone ?? DEFAULT_TIMEZONE,
        updatedAt: new Date(),
      };

      let savedPolicy;
      if (existing) {
        const [updated] = await db
          .update(systemPolicies)
          .set(nextValues)
          .where(eq(systemPolicies.key, DEFAULT_POLICY_KEY))
          .returning();
        savedPolicy = updated;
      } else {
        const [created] = await db
          .insert(systemPolicies)
          .values({
            key: DEFAULT_POLICY_KEY,
            ...nextValues,
          })
          .returning();
        savedPolicy = created;
      }

      if (egressAllowlistFile) {
        try {
          await syncEgressAllowlistFile(egressAllowlistFile, nextValues.egressAllowlist);
        } catch (err) {
          request.log.error({ err, egressAllowlistFile }, 'Failed to sync egress allowlist file');
          return reply.code(500).send({
            error: 'Policy saved to database, but failed to sync egress allowlist to proxy',
          });
        }
      }

      return reply.send({ policy: savedPolicy, limits });
    },
  );
}
