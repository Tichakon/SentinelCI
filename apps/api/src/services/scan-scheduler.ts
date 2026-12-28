import { and, asc, eq, inArray, lte } from 'drizzle-orm';
import {
  projects,
  repoUrlMatchKey,
  scans,
  scanSchedules,
  users,
  type Database,
  type SchedulePausedReason,
} from '@scanner/db';
import { canUseCredential, insertScan } from './create-scan.js';
import { getProjectAccess, SCANNING_ROLES } from './project-access.js';
import { nextRunAt } from './schedule-time.js';

const CHECK_INTERVAL_MS = 20_000;
const BATCH = 100;
const LOST_AFTER_MS = 2 * 60_000;

type Schedule = typeof scanSchedules.$inferSelect;
type Project = typeof projects.$inferSelect;
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

interface Log {
  info: (obj: object, msg: string) => void;
  error: (obj: object, msg: string) => void;
}

/** Access may have changed since the schedule was saved, so everything is checked for each run. */
async function findProblem(
  tx: Tx,
  schedule: Schedule,
  project: Project,
): Promise<SchedulePausedReason | null> {
  if (!schedule.responsibleUserId) {
    return 'user_missing';
  }
  const [user] = await tx
    .select({ id: users.id, email: users.email, role: users.role })
    .from(users)
    .where(eq(users.id, schedule.responsibleUserId));
  if (!user) {
    return 'user_missing';
  }
  const access = await getProjectAccess(tx, project.id, user);
  if (!access || !SCANNING_ROLES.includes(access.role)) {
    return 'no_access';
  }
  // An owner could otherwise point the project at a server that collects this user's credential
  if (repoUrlMatchKey(project.repoUrl) !== repoUrlMatchKey(schedule.repoUrl)) {
    return 'repo_changed';
  }
  if (
    schedule.usesCredential &&
    (!schedule.credentialId || !(await canUseCredential(tx, schedule.credentialId, user)))
  ) {
    return 'credential_unusable';
  }
  // Without its template the scan would silently run the repository's own pipeline
  if (schedule.usesTemplate && !schedule.templateId) {
    return 'template_missing';
  }
  return null;
}

/** Handles one due schedule. Returns the new scan's id, or null when nothing was started. */
async function runSchedule(db: Database, id: string, now: Date): Promise<string | null> {
  return db.transaction(async (tx) => {
    // Another API instance may be handling it: skip instead of scanning twice
    const [schedule] = await tx
      .select()
      .from(scanSchedules)
      .where(
        and(
          eq(scanSchedules.id, id),
          eq(scanSchedules.enabled, true),
          lte(scanSchedules.nextRunAt, now),
        ),
      )
      .for('update', { skipLocked: true });
    if (!schedule) {
      return null;
    }
    const [project] = await tx.select().from(projects).where(eq(projects.id, schedule.projectId));
    const problem = await findProblem(tx, schedule, project!);
    if (problem) {
      await tx
        .update(scanSchedules)
        .set({ enabled: false, pausedReason: problem, updatedAt: now })
        .where(eq(scanSchedules.id, id));
      return null;
    }
    // Counted from now: runs missed while the system was off become a single one
    await tx
      .update(scanSchedules)
      .set({ nextRunAt: nextRunAt(schedule, now) })
      .where(eq(scanSchedules.id, id));
    const [unfinished] = await tx
      .select({ id: scans.id })
      .from(scans)
      .where(and(eq(scans.scheduleId, id), inArray(scans.status, ['queued', 'running'])))
      .limit(1);
    if (unfinished) {
      return null;
    }
    const scan = await insertScan(tx, {
      projectId: project!.id,
      repoUrl: project!.repoUrl,
      branch: schedule.branch,
      templateId: schedule.templateId,
      credentialId: schedule.credentialId,
      ignorePaths: project!.ignorePaths,
      trigger: 'schedule',
      scheduleId: id,
      createdBy: schedule.responsibleUserId!,
    });
    return scan.id;
  });
}

/** Starts every schedule that is due and returns the ids of the new scans. */
export async function runDueSchedules(
  db: Database,
  enqueue: (scanId: string) => Promise<void>,
  log: Log,
  now: Date = new Date(),
): Promise<string[]> {
  const due = await db
    .select({ id: scanSchedules.id })
    .from(scanSchedules)
    .where(and(eq(scanSchedules.enabled, true), lte(scanSchedules.nextRunAt, now)))
    .orderBy(asc(scanSchedules.nextRunAt))
    .limit(BATCH);
  const started: string[] = [];
  for (const { id } of due) {
    let scanId: string | null = null;
    try {
      scanId = await runSchedule(db, id, now);
      if (!scanId) {
        continue;
      }
      await enqueue(scanId);
      started.push(scanId);
      log.info({ scheduleId: id, scanId }, 'Started a scheduled scan');
    } catch (err) {
      log.error({ err, scheduleId: id }, 'Scheduled scan could not be started');
      if (scanId) {
        // Not in the queue: left as "queued" it would block every later run
        await db
          .update(scans)
          .set({ status: 'failed', errorMessage: 'The scan could not be queued', finishedAt: now })
          .where(eq(scans.id, scanId))
          .catch(() => undefined);
      }
    }
  }
  return started;
}

/**
 * Scans can vanish from the queue, for example when Redis restarts empty. They would wait forever
 * and block their schedule. Adding one that is still in the queue does nothing: its job id is fixed.
 */
export async function requeueLostScans(
  db: Database,
  enqueue: (scanId: string) => Promise<void>,
  now: Date = new Date(),
): Promise<void> {
  const waiting = await db
    .select({ id: scans.id })
    .from(scans)
    .where(and(eq(scans.status, 'queued'), lte(scans.createdAt, new Date(now.getTime() - LOST_AFTER_MS))))
    .orderBy(asc(scans.createdAt))
    .limit(BATCH);
  for (const { id } of waiting) {
    await enqueue(id);
  }
}

/** Runs `task` repeatedly without overlapping itself. Returns a function that stops it. */
export function repeat(task: () => Promise<unknown>, intervalMs: number, log: Log): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout;
  const loop = async () => {
    try {
      await task();
    } catch (err) {
      log.error({ err }, 'Background task failed; trying again later');
    }
    if (!stopped) {
      timer = setTimeout(() => void loop(), intervalMs);
    }
  };
  timer = setTimeout(() => void loop(), 1000);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

export function startScheduler(
  db: Database,
  enqueue: (scanId: string) => Promise<void>,
  log: Log,
): () => void {
  return repeat(
    async () => {
      await requeueLostScans(db, enqueue);
      await runDueSchedules(db, enqueue, log);
    },
    CHECK_INTERVAL_MS,
    log,
  );
}
