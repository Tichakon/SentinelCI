import { and, asc, eq, inArray, lte } from 'drizzle-orm';
import {
  notificationChannels,
  notificationDeliveries,
  projects,
  scans,
  type Database,
  type NotificationEvent,
} from '@scanner/db';
import { compareWithPrevious, type ScanComparison } from '../scan-comparison.js';
import { repeat } from '../scan-scheduler.js';
import { DeliveryError } from './http.js';
import type { ScanMessage } from './message.js';
import type { Sender } from './sender.js';

const CHECK_INTERVAL_MS = 5_000;
const BATCH = 50;
const PARALLEL = 10;
const MINUTE = 60_000;
/** Wait after the 1st, 2nd... failed attempt. After the last one the delivery is given up. */
export const RETRY_DELAYS_MS = [MINUTE, 5 * MINUTE, 30 * MINUTE, 120 * MINUTE];

interface Log {
  info: (obj: object, msg: string) => void;
  error: (obj: object, msg: string) => void;
}
type Scan = typeof scans.$inferSelect;

function countNew(comparison: ScanComparison | null): ScanMessage['newFindings'] {
  if (!comparison) {
    return null;
  }
  const count = (severity: string) => comparison.added.filter((f) => f.severity === severity).length;
  return {
    critical: count('critical'),
    high: count('high'),
    uncompared: comparison.counts.uncompared,
  };
}

/**
 * Queues the messages of finished scans. Reads the database instead of being called by the worker,
 * because a scan can end in several ways (finished, crashed, interrupted by a restart). Clearing
 * the flag and adding the messages is one transaction, so nothing is lost or queued twice.
 */
export async function queueNotifications(db: Database): Promise<number> {
  const finished = await db
    .select({ id: scans.id })
    .from(scans)
    .where(
      and(eq(scans.notifyPending, true), inArray(scans.status, ['completed', 'failed', 'cancelled'])),
    )
    .limit(BATCH);
  let queued = 0;
  for (const { id } of finished) {
    queued += await db.transaction(async (tx) => {
      const [scan] = await tx
        .update(scans)
        .set({ notifyPending: false })
        .where(and(eq(scans.id, id), eq(scans.notifyPending, true)))
        .returning();
      if (!scan?.projectId || scan.status === 'cancelled') {
        return 0;
      }
      const channels = await tx
        .select()
        .from(notificationChannels)
        .where(
          and(eq(notificationChannels.projectId, scan.projectId), eq(notificationChannels.enabled, true)),
        );
      if (channels.length === 0) {
        return 0;
      }
      const added = countNew(await compareWithPrevious(tx, scan));
      const happened: NotificationEvent[] = ['scan_completed'];
      if (scan.status === 'failed') happened.push('scan_failed');
      if (added && added.critical + added.high > 0) happened.push('new_critical_high');
      const rows = channels
        .map((c) => ({ channelId: c.id, scanId: scan.id, events: happened.filter((e) => c.events.includes(e)) }))
        .filter((row) => row.events.length > 0);
      if (rows.length > 0) {
        await tx.insert(notificationDeliveries).values(rows).onConflictDoNothing();
      }
      return rows.length;
    });
  }
  return queued;
}

async function buildMessage(
  db: Database,
  scan: Scan,
  project: { id: string; name: string },
  events: NotificationEvent[],
  webUrl: string,
): Promise<ScanMessage> {
  // Null when the scan ended before producing results: that is not the same as zero findings
  const counts = scan.summaryCountsJson;
  const comparison = counts ? await compareWithPrevious(db, scan) : null;
  return {
    test: false,
    events,
    project: { id: project.id, name: project.name },
    scan: {
      id: scan.id,
      branch: scan.branch,
      commitSha: scan.commitSha,
      status: scan.status,
      trigger: scan.trigger,
      finishedAt: scan.finishedAt?.toISOString() ?? null,
      url: `${webUrl}/scans/${scan.id}`,
    },
    severity: counts && {
      critical: counts.critical ?? 0,
      high: counts.high ?? 0,
      medium: counts.medium ?? 0,
      low: counts.low ?? 0,
      info: counts.info ?? 0,
      total: counts.total ?? 0,
    },
    newFindings: countNew(comparison),
    warnings: comparison?.warnings ?? [],
  };
}

async function deliver(db: Database, id: string, send: Sender, webUrl: string, now: Date, log: Log) {
  const [row] = await db
    .select({
      delivery: notificationDeliveries,
      channel: notificationChannels,
      scan: scans,
      project: { id: projects.id, name: projects.name },
    })
    .from(notificationDeliveries)
    .innerJoin(notificationChannels, eq(notificationChannels.id, notificationDeliveries.channelId))
    .innerJoin(projects, eq(projects.id, notificationChannels.projectId))
    .innerJoin(scans, eq(scans.id, notificationDeliveries.scanId))
    .where(eq(notificationDeliveries.id, id));
  if (!row) {
    return;
  }
  const attempt = row.delivery.attempts + 1;
  const delay = RETRY_DELAYS_MS[attempt - 1];
  // Claim it first. The new time also acts as a lease: if this process dies, it is retried then
  const [claimed] = await db
    .update(notificationDeliveries)
    .set({ attempts: attempt, nextAttemptAt: new Date(now.getTime() + (delay ?? 10 * MINUTE)), updatedAt: now })
    .where(
      and(
        eq(notificationDeliveries.id, id),
        eq(notificationDeliveries.status, 'pending'),
        eq(notificationDeliveries.attempts, row.delivery.attempts),
      ),
    )
    .returning({ id: notificationDeliveries.id });
  if (!claimed) {
    return;
  }

  let status: 'sent' | 'pending' | 'failed' = 'sent';
  let lastError: string | null = null;
  try {
    if (!row.channel.enabled) {
      throw new DeliveryError('channel_disabled', true);
    }
    await send(row.channel, await buildMessage(db, row.scan, row.project, row.delivery.events, webUrl));
  } catch (err) {
    const known = err instanceof DeliveryError ? err : new DeliveryError('internal_error', false);
    lastError = known.code;
    status = known.permanent || delay === undefined ? 'failed' : 'pending';
    log.error({ deliveryId: id, channelId: row.channel.id, code: known.code, status }, 'Notification not delivered');
  }
  await db
    .update(notificationDeliveries)
    .set({ status, lastError, updatedAt: new Date() })
    .where(eq(notificationDeliveries.id, id));
}

export async function deliverNotifications(
  db: Database,
  send: Sender,
  webUrl: string,
  log: Log,
  now: Date = new Date(),
): Promise<void> {
  const due = await db
    .select({ id: notificationDeliveries.id })
    .from(notificationDeliveries)
    .where(and(eq(notificationDeliveries.status, 'pending'), lte(notificationDeliveries.nextAttemptAt, now)))
    .orderBy(asc(notificationDeliveries.nextAttemptAt))
    .limit(BATCH);
  for (let i = 0; i < due.length; i += PARALLEL) {
    await Promise.all(due.slice(i, i + PARALLEL).map((d) => deliver(db, d.id, send, webUrl, now, log)));
  }
}

export function startNotifications(db: Database, send: Sender, webUrl: string, log: Log): () => void {
  return repeat(
    async () => {
      await queueNotifications(db);
      await deliverNotifications(db, send, webUrl, log);
    },
    CHECK_INTERVAL_MS,
    log,
  );
}
