/**
 * Scans this worker runs at once. WORKER_CONCURRENCY is what the machine can take, so the value
 * from /settings can only lower it.
 */
export function effectiveConcurrency(setting: number | null | undefined, serverLimit: number): number {
  if (typeof setting !== 'number' || !Number.isFinite(setting) || setting < 1) {
    return serverLimit;
  }
  return Math.min(Math.floor(setting), serverLimit);
}

/** Running scans are never interrupted: a lower value only delays the next ones. */
export async function applyConcurrency(
  worker: { concurrency: number },
  readSetting: () => Promise<number | null | undefined>,
  serverLimit: number,
  log: (message: string) => void = console.log,
): Promise<void> {
  let next: number;
  try {
    next = effectiveConcurrency(await readSetting(), serverLimit);
  } catch {
    return; // Keep the current value; the next check tries again
  }
  if (worker.concurrency !== next) {
    worker.concurrency = next;
    log(`[worker] Running up to ${next} scan(s) at once (server limit ${serverLimit})`);
  }
}
