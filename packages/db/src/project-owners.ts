import { sql } from 'drizzle-orm';
import type { Database } from './client.js';

/**
 * Upgrade step: projects created before project_members existed get their creator as owner.
 * Safe to repeat: a project that has any member is never touched, so removed owners stay removed.
 */
export async function backfillProjectOwners(db: Database): Promise<number> {
  const result = await db.execute(sql`
    INSERT INTO project_members (project_id, user_id, role, group_id)
    SELECT p.id, p.created_by, 'owner', p.group_id
    FROM projects p
    WHERE p.created_by IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id)
    ON CONFLICT DO NOTHING
  `);
  return result.rowCount ?? 0;
}

/**
 * Runs the backfill at startup. The new schema may be pushed only after the containers are up,
 * so a failed attempt is repeated until it succeeds.
 */
export async function keepBackfillingProjectOwners(
  db: Database,
  log: (message: string) => void,
  retryMs = 5_000,
): Promise<void> {
  try {
    const added = await backfillProjectOwners(db);
    if (added > 0) {
      log(`Recorded the owner of ${added} existing project(s)`);
    }
  } catch (err) {
    log(`Project owner backfill will be retried: ${err instanceof Error ? err.message : String(err)}`);
    setTimeout(() => void keepBackfillingProjectOwners(db, log, retryMs), retryMs).unref();
  }
}
