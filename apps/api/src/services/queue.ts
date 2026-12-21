import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

export interface ScanJobPayload {
  scanId: string;
  action: 'run' | 'retry-dojo';
}

export const SCANS_QUEUE_NAME = 'scans';
export const SCAN_CANCEL_CHANNEL = 'scan-cancel';

export function scanLogsChannel(scanId: string): string {
  return `scan-logs:${scanId}`;
}

export function createQueueService(redisUrl: string) {
  const connection = new Redis(redisUrl, {
    maxRetriesPerRequest: null,
  });

  const scansQueue = new Queue<ScanJobPayload>(SCANS_QUEUE_NAME, {
    connection,
  });

  async function enqueueScan(scanId: string): Promise<void> {
    await scansQueue.add(
      'run-scan',
      { scanId, action: 'run' },
      {
        jobId: `scan-${scanId}`,
        removeOnComplete: 100,
        removeOnFail: 200,
      },
    );
  }

  async function enqueueRetryDojo(scanId: string): Promise<void> {
    await scansQueue.add(
      'retry-dojo',
      { scanId, action: 'retry-dojo' },
      {
        jobId: `retry-dojo-${scanId}-${Date.now()}`,
        removeOnComplete: 100,
        removeOnFail: 200,
      },
    );
  }

  async function cancelScanJob(scanId: string): Promise<void> {
    const job = await scansQueue.getJob(`scan-${scanId}`);
    if (job) {
      const state = await job.getState();
      if (state === 'waiting' || state === 'delayed') {
        await job.remove();
      }
    }
    // Notify any active worker immediately so it aborts and kills running containers
    await connection.publish(
      SCAN_CANCEL_CHANNEL,
      JSON.stringify({ scanId }),
    );
    await connection.publish(
      scanLogsChannel(scanId),
      JSON.stringify({
        type: 'status',
        status: 'cancelled',
        timestamp: new Date().toISOString(),
      }),
    );
  }

  async function subscribeScanLogs(
    scanId: string,
    onMessage: (message: string) => void,
  ): Promise<() => Promise<void>> {
    const subscriber = new Redis(redisUrl, {
      maxRetriesPerRequest: null,
    });
    subscriber.on('error', () => {
      // Prevent unhandled ioredis error events from crashing the API process
    });
    const channel = scanLogsChannel(scanId);

    subscriber.on('message', (ch: string, msg: string) => {
      if (ch === channel) {
        onMessage(msg);
      }
    });

    try {
      await subscriber.subscribe(channel);
    } catch (err) {
      subscriber.disconnect();
      throw err;
    }

    let unsubscribed = false;
    return async () => {
      if (unsubscribed) {
        return;
      }
      unsubscribed = true;
      try {
        await subscriber.unsubscribe(channel);
      } catch {
        // Ignore unsubscribe error if connection already dropped
      } finally {
        subscriber.disconnect();
      }
    };
  }

  async function close(): Promise<void> {
    await scansQueue.close();
    connection.disconnect();
  }

  return {
    scansQueue,
    enqueueScan,
    enqueueRetryDojo,
    cancelScanJob,
    subscribeScanLogs,
    close,
  };
}

export type QueueService = ReturnType<typeof createQueueService>;
