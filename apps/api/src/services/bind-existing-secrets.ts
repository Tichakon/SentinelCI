import { and, eq, inArray, not } from 'drizzle-orm';
import {
  credentials,
  projects,
  projectScannerSecrets,
  systemPolicies,
  type Database,
} from '@scanner/db';

/** Credentials the worker uses itself to upload results; never offered to or injected into scans. */
export async function findDojoCredentialIds(db: Pick<Database, 'select'>): Promise<string[]> {
  const policies = await db.select({ config: systemPolicies.defectdojoConfig }).from(systemPolicies);
  return policies.flatMap((p) => (p.config?.credentialId ? [p.config.credentialId] : []));
}

/**
 * One-time upgrade step: before bindings existed, a scan received every scanner secret of its
 * owner. Binds those so existing projects keep working. Does nothing once any binding exists,
 * otherwise a second run would bring back secrets a user has removed.
 */
export async function bindExistingSecrets(
  db: Database,
): Promise<{ status: 'done' | 'skipped'; bound: number }> {
  return db.transaction(async (tx) => {
    const [any] = await tx.select().from(projectScannerSecrets).limit(1);
    if (any) {
      return { status: 'skipped' as const, bound: 0 };
    }
    const dojoIds = await findDojoCredentialIds(tx);
    const pairs = await tx
      .select({ projectId: projects.id, credentialId: credentials.id })
      .from(projects)
      .innerJoin(credentials, eq(credentials.createdBy, projects.createdBy))
      .where(
        and(
          eq(credentials.type, 'scanner_secret'),
          ...(dojoIds.length > 0 ? [not(inArray(credentials.id, dojoIds))] : []),
        ),
      );
    if (pairs.length > 0) {
      await tx.insert(projectScannerSecrets).values(pairs);
    }
    return { status: 'done' as const, bound: pairs.length };
  });
}
