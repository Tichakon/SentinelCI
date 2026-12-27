import { and, asc, desc, eq, exists, inArray, isNotNull, isNull, ne, notExists, notInArray, or, sql } from 'drizzle-orm';
import {
  credentials,
  credentialShares,
  createExternalIdentity,
  projectMembers,
  projects,
  projectScannerSecrets,
  scans,
  type Database,
  type ExternalIdentity,
  type ProjectRole,
} from '@scanner/db';
import { isAdmin } from '../routes/auth.js';

export type DbOrTx = Pick<Database, 'select' | 'insert' | 'update' | 'delete'>;
type Reader = Pick<Database, 'select'>;
type User = Parameters<typeof isAdmin>[0];

const RANK: Record<ProjectRole, number> = { viewer: 1, editor: 2, owner: 3 };
/** Roles that may start scans, and so may have scanner secrets injected. */
export const SCANNING_ROLES: ProjectRole[] = ['owner', 'editor'];

export interface ProjectAccess {
  /** Effective role: an admin acts as owner of every project. */
  role: ProjectRole;
  /** False for an admin who was not added to the project. */
  isMember: boolean;
  groupId: string | null;
}

export async function getProjectAccess(
  db: Reader,
  projectId: string,
  user: User,
): Promise<ProjectAccess | null> {
  const [row] = await db
    .select({ role: projectMembers.role, groupId: projectMembers.groupId })
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, user.id)))
    .limit(1);
  if (isAdmin(user)) {
    return { role: 'owner', isMember: Boolean(row), groupId: row?.groupId ?? null };
  }
  return row ? { role: row.role, isMember: true, groupId: row.groupId } : null;
}

export interface Denied {
  code: 403 | 404;
  body: { error: string };
}

/** Non-members get 404 so that the answer does not reveal that the resource exists. */
export function denyRole(
  role: ProjectRole | null | undefined,
  needed: ProjectRole,
  notFound: string,
): Denied | null {
  if (!role) {
    return { code: 404, body: { error: notFound } };
  }
  if (RANK[role] < RANK[needed]) {
    return { code: 403, body: { error: `This action requires the project ${needed} role` } };
  }
  return null;
}

/**
 * A scan follows the membership of its project, also for the user who started it. Only a scan
 * without a project belongs to its creator.
 */
export async function getScanRole(
  db: Reader,
  scan: { projectId?: string | null; createdBy: string | null },
  user: User,
): Promise<ProjectRole | null> {
  if (isAdmin(user)) {
    return 'owner';
  }
  if (scan.projectId) {
    return (await getProjectAccess(db, scan.projectId, user))?.role ?? null;
  }
  return scan.createdBy !== null && scan.createdBy === user.id ? 'owner' : null;
}

/** SQL form of getScanRole for lists; undefined means no restriction. */
export function visibleScans(db: Reader, user: User) {
  if (isAdmin(user)) {
    return undefined;
  }
  return or(
    inArray(
      scans.projectId,
      db
        .select({ id: projectMembers.projectId })
        .from(projectMembers)
        .where(eq(projectMembers.userId, user.id)),
    ),
    and(isNull(scans.projectId), eq(scans.createdBy, user.id)),
  );
}

/** Creates a project together with its first owner; null when the creator already has this repository. */
export async function insertOwnedProject(
  db: Database,
  userId: string,
  values: Omit<typeof projects.$inferInsert, 'createdBy' | 'groupId' | keyof ExternalIdentity>,
  groupId: string | null = null,
) {
  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(projects)
      .values({
        ...values,
        ...createExternalIdentity(values.name, values.repoUrl),
        createdBy: userId,
      })
      .onConflictDoNothing({ target: [projects.createdBy, projects.repoUrl] })
      .returning();
    if (!created) {
      return null;
    }
    await tx
      .insert(projectMembers)
      .values({ projectId: created.id, userId, role: 'owner', groupId });
    return { ...created, groupId };
  });
}

/** Project of this repository that the user may scan, preferring one they created. */
export async function findScannableProject(
  db: Reader,
  userId: string,
  repoKey: string,
  excludeId?: string,
) {
  const [row] = await db
    .select({ project: projects })
    .from(projects)
    .innerJoin(projectMembers, eq(projectMembers.projectId, projects.id))
    .where(
      and(
        eq(projectMembers.userId, userId),
        inArray(projectMembers.role, SCANNING_ROLES),
        sql`lower(${projects.repoUrl}) = ${repoKey}`,
        excludeId ? ne(projects.id, excludeId) : undefined,
      ),
    )
    .orderBy(desc(sql`coalesce(${projects.createdBy} = ${userId}, false)`), asc(projects.createdAt))
    .limit(1);
  return row?.project ?? null;
}

/** Leaves only the selections this user could have made themself. */
export async function keepBindingsUsableBy(tx: DbOrTx, projectId: string, userId: string): Promise<void> {
  const usable = tx
    .select({ id: credentials.id })
    .from(credentials)
    .leftJoin(
      credentialShares,
      and(eq(credentialShares.credentialId, credentials.id), eq(credentialShares.userId, userId)),
    )
    .where(or(eq(credentials.createdBy, userId), isNotNull(credentialShares.userId)));
  await tx
    .delete(projectScannerSecrets)
    .where(
      and(
        eq(projectScannerSecrets.projectId, projectId),
        notInArray(projectScannerSecrets.credentialId, usable),
      ),
    );
}

/**
 * Removes selections of secrets the given users could use, in projects where nobody who can start
 * scans can use them any more. The worker checks again at scan time; this stops a selection from
 * silently returning when access is given back later.
 */
export async function dropUnusableBindings(
  tx: DbOrTx,
  userIds: string[],
  scope: { projectId?: string; credentialId?: string },
): Promise<void> {
  if (userIds.length === 0) {
    return;
  }
  const usableBy = (userId: ReturnType<typeof sql> | typeof projectMembers.userId) =>
    or(
      sql`${credentials.createdBy} = ${userId}`,
      exists(
        tx
          .select({ one: sql`1` })
          .from(credentialShares)
          .where(
            and(
              eq(credentialShares.credentialId, credentials.id),
              sql`${credentialShares.userId} = ${userId}`,
            ),
          ),
      ),
    );
  const stale = await tx
    .select({
      projectId: projectScannerSecrets.projectId,
      credentialId: projectScannerSecrets.credentialId,
    })
    .from(projectScannerSecrets)
    .innerJoin(credentials, eq(credentials.id, projectScannerSecrets.credentialId))
    .where(
      and(
        scope.projectId ? eq(projectScannerSecrets.projectId, scope.projectId) : undefined,
        scope.credentialId
          ? eq(projectScannerSecrets.credentialId, scope.credentialId)
          : or(...userIds.map((id) => usableBy(sql`${id}::uuid`))),
        // Sharing ended: only the projects of the people who lost the secret
        scope.projectId
          ? undefined
          : exists(
              tx
                .select({ one: sql`1` })
                .from(projectMembers)
                .where(
                  and(
                    eq(projectMembers.projectId, projectScannerSecrets.projectId),
                    inArray(projectMembers.userId, userIds),
                  ),
                ),
            ),
        notExists(
          tx
            .select({ one: sql`1` })
            .from(projectMembers)
            .where(
              and(
                eq(projectMembers.projectId, projectScannerSecrets.projectId),
                inArray(projectMembers.role, SCANNING_ROLES),
                usableBy(projectMembers.userId),
              ),
            ),
        ),
      ),
    );
  for (const row of stale) {
    await tx
      .delete(projectScannerSecrets)
      .where(
        and(
          eq(projectScannerSecrets.projectId, row.projectId),
          eq(projectScannerSecrets.credentialId, row.credentialId),
        ),
      );
  }
}
