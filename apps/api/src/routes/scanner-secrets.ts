import type { FastifyInstance } from 'fastify';
import { and, asc, eq, inArray, isNotNull, or } from 'drizzle-orm';
import { z } from 'zod';
import {
  credentials,
  credentialShares,
  decryptSecret,
  projects,
  projectScannerSecrets,
  scannerSecretEnv,
  users,
  type Database,
} from '@scanner/db';
import { findDojoCredentialIds } from '../services/bind-existing-secrets.js';
import { denyRole, dropUnusableBindings, getProjectAccess } from '../services/project-access.js';
import { authenticate, requireAdmin } from './auth.js';

const idParamSchema = z.object({ id: z.string().uuid() });
const bindSchema = z.object({ credentialIds: z.array(z.string().uuid()).max(50) });
const shareSchema = z.object({ userIds: z.array(z.string().uuid()).max(500) });

type Reader = Pick<Database, 'select'>;

/** Scanner secrets a user may bind: their own, and those currently shared with them. */
async function findUsableSecrets(db: Reader, userId: string, vaultKey: string) {
  const [rows, dojoIds] = await Promise.all([
    db
      .select({
        id: credentials.id,
        name: credentials.name,
        createdBy: credentials.createdBy,
        encryptedPayload: credentials.encryptedPayload,
      })
      .from(credentials)
      .leftJoin(
        credentialShares,
        and(eq(credentialShares.credentialId, credentials.id), eq(credentialShares.userId, userId)),
      )
      .where(
        and(
          eq(credentials.type, 'scanner_secret'),
          isNotNull(credentials.createdBy),
          or(eq(credentials.createdBy, userId), isNotNull(credentialShares.userId)),
        ),
      )
      .orderBy(asc(credentials.createdAt), asc(credentials.id)),
    findDojoCredentialIds(db),
  ]);
  return rows
    .filter((row) => !dojoIds.includes(row.id))
    .map((row) => {
      let keys: string[] = [];
      try {
        keys = Object.keys(scannerSecretEnv(row.name, decryptSecret(row.encryptedPayload, vaultKey)));
      } catch {
        // Saved with another VAULT_MASTER_KEY: the worker skips it too, so it sets no variable
      }
      return { id: row.id, name: row.name, keys, shared: row.createdBy !== userId };
    });
}

function findKeyConflicts(secrets: Array<{ name: string; keys: string[] }>) {
  const byKey = new Map<string, string[]>();
  for (const secret of secrets) {
    for (const key of secret.keys) {
      byKey.set(key, [...(byKey.get(key) ?? []), secret.name]);
    }
  }
  return [...byKey].filter(([, names]) => names.length > 1).map(([key, names]) => ({ key, names }));
}

export async function registerScannerSecretRoutes(
  app: FastifyInstance,
  db: Database,
  vaultKey: string,
): Promise<void> {
  app.get(
    '/api/projects/:id/scanner-secrets',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid project ID' });
      }
      const [project] = await db
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.id, params.data.id))
        .limit(1);
      const access = project ? await getProjectAccess(db, project.id, request.user) : null;
      const denied = denyRole(access?.role, 'editor', 'Project not found');
      if (denied || !project) {
        return reply
          .code(denied?.code ?? 404)
          .send(denied?.body ?? { error: 'Project not found' });
      }
      const [usable, bound] = await Promise.all([
        findUsableSecrets(db, request.user.id, vaultKey),
        db
          .select({ id: projectScannerSecrets.credentialId })
          .from(projectScannerSecrets)
          .where(eq(projectScannerSecrets.projectId, project.id)),
      ]);
      const boundIds = new Set(bound.map((b) => b.id));
      return reply.send({ secrets: usable.map((s) => ({ ...s, selected: boundIds.has(s.id) })) });
    },
  );

  app.put(
    '/api/projects/:id/scanner-secrets',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      const parsed = bindSchema.safeParse(request.body);
      if (!params.success || !parsed.success) {
        return reply.code(400).send({ error: 'Invalid input' });
      }
      const wanted = new Set(parsed.data.credentialIds);

      const outcome = await db.transaction(async (tx) => {
        // Locked so that two saves at once cannot leave a mix of both selections
        const [project] = await tx
          .select({ id: projects.id })
          .from(projects)
          .where(eq(projects.id, params.data.id))
          .for('update');
        const access = project ? await getProjectAccess(tx, project.id, request.user) : null;
        const denied = denyRole(access?.role, 'editor', 'Project not found');
        if (denied || !project) {
          return denied ?? { code: 404, body: { error: 'Project not found' } };
        }
        const usable = await findUsableSecrets(tx, request.user.id, vaultKey);
        const chosen = usable.filter((s) => wanted.has(s.id));
        if (chosen.length !== wanted.size) {
          return { code: 404, body: { error: 'Selected secret not found' } };
        }
        const conflicts = findKeyConflicts(chosen);
        if (conflicts.length > 0) {
          return {
            code: 409,
            body: { error: 'Two selected secrets set the same variable', conflicts },
          };
        }
        // Selections of secrets this user cannot see belong to other members and stay
        if (usable.length > 0) {
          await tx.delete(projectScannerSecrets).where(
            and(
              eq(projectScannerSecrets.projectId, project.id),
              inArray(
                projectScannerSecrets.credentialId,
                usable.map((s) => s.id),
              ),
            ),
          );
        }
        if (chosen.length > 0) {
          await tx
            .insert(projectScannerSecrets)
            .values(chosen.map((s) => ({ projectId: project.id, credentialId: s.id })));
        }
        return {
          code: 200,
          body: { secrets: usable.map((s) => ({ ...s, selected: wanted.has(s.id) })) },
        };
      });
      return reply.code(outcome.code).send(outcome.body);
    },
  );

  // Whoever may use a secret in a scan can read its value, so an admin shares only their own
  const ownSecret = (credentialId: string, userId: string) =>
    and(
      eq(credentials.id, credentialId),
      eq(credentials.type, 'scanner_secret'),
      eq(credentials.createdBy, userId),
    );

  async function listMembers(tx: Reader, credentialId: string) {
    const rows = await tx
      .select({ id: users.id, email: users.email, sharedWith: credentialShares.userId })
      .from(users)
      .leftJoin(
        credentialShares,
        and(eq(credentialShares.userId, users.id), eq(credentialShares.credentialId, credentialId)),
      )
      .where(eq(users.role, 'member'))
      .orderBy(asc(users.email));
    return rows.map(({ sharedWith, ...user }) => ({ ...user, shared: sharedWith !== null }));
  }

  app.get(
    '/api/credentials/:id/shares',
    { preHandler: requireAdmin },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid credential ID' });
      }
      const [secret] = await db
        .select({ id: credentials.id })
        .from(credentials)
        .where(ownSecret(params.data.id, request.user.id))
        .limit(1);
      if (!secret) {
        return reply.code(404).send({ error: 'Credential not found' });
      }
      return reply.send({ members: await listMembers(db, secret.id) });
    },
  );

  app.put(
    '/api/credentials/:id/shares',
    { preHandler: requireAdmin },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      const parsed = shareSchema.safeParse(request.body);
      if (!params.success || !parsed.success) {
        return reply.code(400).send({ error: 'Invalid input' });
      }
      const userIds = [...new Set(parsed.data.userIds)];

      const outcome = await db.transaction(async (tx) => {
        const [secret] = await tx
          .select({ id: credentials.id })
          .from(credentials)
          .where(ownSecret(params.data.id, request.user.id))
          .for('update');
        if (!secret) {
          return { code: 404, body: { error: 'Credential not found' } };
        }
        const before = await listMembers(tx, secret.id);
        if (userIds.some((id) => !before.some((m) => m.id === id))) {
          return { code: 400, body: { error: 'Secrets can only be shared with existing members' } };
        }
        const removed = before.filter((m) => m.shared && !userIds.includes(m.id)).map((m) => m.id);
        if (removed.length > 0) {
          await tx
            .delete(credentialShares)
            .where(
              and(eq(credentialShares.credentialId, secret.id), inArray(credentialShares.userId, removed)),
            );
          await dropUnusableBindings(tx, removed, { credentialId: secret.id });
        }
        if (userIds.length > 0) {
          await tx
            .insert(credentialShares)
            .values(userIds.map((userId) => ({ credentialId: secret.id, userId })))
            .onConflictDoNothing();
        }
        return {
          code: 200,
          body: { members: before.map((m) => ({ ...m, shared: userIds.includes(m.id) })) },
        };
      });
      return reply.code(outcome.code).send(outcome.body);
    },
  );
}
