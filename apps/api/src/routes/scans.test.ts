import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import {
  credentials,
  projectMembers,
  projects,
  scanFindings,
  scanJobs,
  scans,
  type Database,
} from '@scanner/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { QueueService } from '../services/queue.js';
import { registerScanRoutes } from './scans.js';

const USER_A = '00000000-0000-4000-8000-000000000001';
const USER_B = '00000000-0000-4000-8000-000000000002';
const ADMIN_ID = '00000000-0000-4000-8000-000000000099';
const SCAN_A_ID = '11111111-2222-4333-8444-555555555501';
const SCAN_B_ID = '11111111-2222-4333-8444-555555555502';
const CRED_A_ID = '22222222-2222-4333-8444-555555555501';
const PROJ_A_ID = '33333333-2222-4333-8444-555555555501';

let artifactsRoot: string;
let prevArtifactsDir: string | undefined;

interface FakeStore {
  scans: Array<{
    id: string;
    projectId: string | null;
    repoUrl: string;
    branch: string;
    credentialId: string | null;
    status: string;
    createdBy: string | null;
    createdAt: Date;
    finishedAt?: Date | null;
  }>;
  scanJobs: Array<{
    id: string;
    scanId: string;
    stage?: string;
    jobName: string;
    jobOrder?: number;
    status: string;
    exitCode: number | null;
  }>;
  scanFindings: Array<{ id: string; scanId: string }>;
  credentials: Array<{ id: string; createdBy: string | null }>;
  projects: Array<{ id: string; repoUrl: string; ignorePaths: string[] | null; createdBy: string | null }>;
}

function makeStore(): FakeStore {
  const now = new Date();
  return {
    scans: [
      {
        id: SCAN_A_ID,
        projectId: PROJ_A_ID,
        repoUrl: 'https://github.com/acme/secret-a',
        branch: 'main',
        credentialId: CRED_A_ID,
        status: 'running',
        createdBy: USER_A,
        createdAt: now,
      },
      {
        id: SCAN_B_ID,
        projectId: null,
        repoUrl: 'https://github.com/acme/app-b',
        branch: 'main',
        credentialId: null,
        status: 'completed',
        createdBy: USER_B,
        createdAt: now,
      },
    ],
    scanJobs: [
      {
        id: 'job-a-1',
        scanId: SCAN_A_ID,
        jobName: 'semgrep',
        status: 'completed',
        exitCode: 0,
      },
      {
        id: 'job-a-2',
        scanId: SCAN_A_ID,
        jobName: 'build / test',
        status: 'completed',
        exitCode: 0,
      },
    ],
    scanFindings: [],
    credentials: [{ id: CRED_A_ID, createdBy: USER_A }],
    projects: [
      {
        id: PROJ_A_ID,
        repoUrl: 'https://github.com/acme/secret-a',
        ignorePaths: null,
        createdBy: USER_A,
      },
    ],
  };
}

function extractUuids(cond: unknown): string[] {
  const found: string[] = [];
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    const rec = node as Record<string, unknown>;
    if (typeof rec.value === 'string' && /^[0-9a-f-]{36}$/i.test(rec.value)) {
      found.push(rec.value);
    }
    if (Array.isArray(rec.queryChunks)) {
      rec.queryChunks.forEach(visit);
    }
  };
  visit(cond);
  return found;
}

function createFakeDb(store: FakeStore): Database {
  const filterRows = (table: unknown, cond?: unknown) => {
    const ids = cond ? extractUuids(cond) : [];
    if (table === scans) {
      if (ids.length === 0) return [...store.scans];
      const byId = store.scans.filter((s) => ids.includes(s.id));
      if (byId.length > 0) {
        return byId.filter((s) => ids.every((id) => s.id === id || s.createdBy === id));
      }
      return store.scans.filter((s) => s.createdBy !== null && ids.includes(s.createdBy));
    }
    if (table === scanJobs) {
      if (ids.length === 0) return [...store.scanJobs];
      return store.scanJobs.filter((j) => ids.includes(j.scanId));
    }
    if (table === scanFindings) {
      return store.scanFindings.filter((f) => ids.length === 0 || ids.includes(f.scanId));
    }
    if (table === credentials) {
      if (ids.length === 0) return [...store.credentials];
      return store.credentials.filter((c) => ids.includes(c.id));
    }
    if (table === projectMembers) {
      return store.projects
        .filter((p) => ids.includes(p.id) && p.createdBy !== null && ids.includes(p.createdBy))
        .map(() => ({ role: 'owner', groupId: null }));
    }
    if (table === projects) {
      if (ids.length === 0) return [...store.projects];
      return store.projects.filter(
        (p) => ids.every((id) => p.id === id || p.createdBy === id),
      );
    }
    return [];
  };

  return {
    select: () => ({
      from: (table: unknown) => {
        const makeChain = (cond?: unknown) => {
          const rows = () => filterRows(table, cond);
          const promise = Promise.resolve().then(() => rows());
          return Object.assign(promise, {
            where: (c: unknown) => makeChain(c),
            orderBy: (..._args: unknown[]) => {
              const orderedRows = () => {
                const list = [...rows()];
                if (table === scanJobs) {
                  list.sort((a, b) => {
                    const ja = a as { jobOrder?: number; stage?: string; jobName?: string };
                    const jb = b as { jobOrder?: number; stage?: string; jobName?: string };
                    const orderDiff = (ja.jobOrder ?? 0) - (jb.jobOrder ?? 0);
                    if (orderDiff !== 0) return orderDiff;
                    const stageDiff = String(ja.stage ?? '').localeCompare(String(jb.stage ?? ''));
                    if (stageDiff !== 0) return stageDiff;
                    return String(ja.jobName ?? '').localeCompare(String(jb.jobName ?? ''));
                  });
                }
                return list;
              };
              const orderedPromise = Promise.resolve().then(() => orderedRows());
              return Object.assign(orderedPromise, {
                limit: (n: number) => Promise.resolve(orderedRows().slice(0, n)),
              });
            },
            limit: (n: number) => Promise.resolve(rows().slice(0, n)),
          });
        };
        return makeChain();
      },
    }),
    insert: (table: unknown) => ({
      values: (val: Record<string, unknown>) => ({
        returning: async () => {
          if (table === scans) {
            const row = {
              id: '99999999-2222-4333-8444-555555555501',
              projectId: (val.projectId as string | null) ?? null,
              repoUrl: String(val.repoUrl),
              branch: String(val.branch),
              credentialId: (val.credentialId as string | null) ?? null,
              status: 'queued',
              createdBy: (val.createdBy as string | null) ?? null,
              createdAt: new Date(),
            };
            store.scans.push(row);
            return [row];
          }
          return [];
        },
        onConflictDoNothing: () => ({
          returning: async () => [],
        }),
      }),
    }),
    update: (table: unknown) => ({
      set: (values: Record<string, unknown>) => ({
        where: (cond: unknown) => ({
          returning: async () => {
            if (table !== scans) return [];
            const matched = filterRows(scans, cond);
            if (matched.length === 0) return [];
            const target = matched[0] as FakeStore['scans'][number];
            const idx = store.scans.findIndex((s) => s.id === target.id);
            const updated = { ...target, ...values };
            store.scans[idx] = updated;
            return [updated];
          },
        }),
      }),
    }),
  } as unknown as Database;
}

function makeQueueMocks() {
  const queueService: QueueService = {
    scansQueue: {} as QueueService['scansQueue'],
    enqueueScan: vi.fn(async () => undefined),
    enqueueRetryDojo: vi.fn(async () => undefined),
    cancelScanJob: vi.fn(async () => undefined),
    subscribeScanLogs: vi.fn(async () => async () => undefined),
    close: vi.fn(async () => undefined),
  };
  return queueService;
}

async function buildApp(store: FakeStore) {
  const app: FastifyInstance = Fastify();
  await app.register(jwt, { secret: 'test-secret-for-scans' });
  const queueService = makeQueueMocks();
  await registerScanRoutes(app, createFakeDb(store), queueService);
  await app.ready();
  const tokenA = app.jwt.sign({ id: USER_A, email: 'a@example.com', role: 'member' });
  const tokenB = app.jwt.sign({ id: USER_B, email: 'b@example.com', role: 'member' });
  const tokenAdmin = app.jwt.sign({ id: ADMIN_ID, email: 'admin@example.com', role: 'admin' });
  return { app, queueService, tokenA, tokenB, tokenAdmin };
}

beforeAll(async () => {
  artifactsRoot = await mkdtemp(join(tmpdir(), 'scan-routes-'));
  prevArtifactsDir = process.env.ARTIFACTS_DIR;
  process.env.ARTIFACTS_DIR = artifactsRoot;
  await mkdir(join(artifactsRoot, SCAN_A_ID, 'logs'), { recursive: true });
  await writeFile(join(artifactsRoot, SCAN_A_ID, 'logs', 'semgrep.log'), 'private-scan-log', 'utf8');
  await writeFile(join(artifactsRoot, SCAN_A_ID, 'logs', 'build_test.log'), 'special-job-log', 'utf8');
});

afterAll(async () => {
  if (prevArtifactsDir === undefined) {
    delete process.env.ARTIFACTS_DIR;
  } else {
    process.env.ARTIFACTS_DIR = prevArtifactsDir;
  }
  await rm(artifactsRoot, { recursive: true, force: true });
});

describe('scan routes — ownership & IDOR protection', () => {
  it('lists only own scans for member and all scans for admin', async () => {
    const store = makeStore();
    const { app, tokenA, tokenAdmin } = await buildApp(store);
    try {
      const resA = await app.inject({
        method: 'GET',
        url: '/api/scans',
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(resA.statusCode).toBe(200);
      expect(resA.json().scans.map((s: { id: string }) => s.id)).toEqual([SCAN_A_ID]);

      const resAdmin = await app.inject({
        method: 'GET',
        url: '/api/scans',
        headers: { authorization: `Bearer ${tokenAdmin}` },
      });
      expect(resAdmin.statusCode).toBe(200);
      expect(resAdmin.json().scans).toHaveLength(2);
    } finally {
      await app.close();
    }
  });

  it('blocks member from reading, cancelling, retrying, streaming, or reading job logs of another user scan', async () => {
    const store = makeStore();
    const { app, queueService, tokenA, tokenB, tokenAdmin } = await buildApp(store);
    try {
      const detailCross = await app.inject({
        method: 'GET',
        url: `/api/scans/${SCAN_A_ID}`,
        headers: { authorization: `Bearer ${tokenB}` },
      });
      expect([403, 404]).toContain(detailCross.statusCode);

      const cancelCross = await app.inject({
        method: 'POST',
        url: `/api/scans/${SCAN_A_ID}/cancel`,
        headers: { authorization: `Bearer ${tokenB}` },
      });
      expect([403, 404]).toContain(cancelCross.statusCode);
      expect(queueService.cancelScanJob).not.toHaveBeenCalled();

      const retryCross = await app.inject({
        method: 'POST',
        url: `/api/scans/${SCAN_A_ID}/retry-dojo`,
        headers: { authorization: `Bearer ${tokenB}` },
      });
      expect([403, 404]).toContain(retryCross.statusCode);
      expect(queueService.enqueueRetryDojo).not.toHaveBeenCalled();

      const streamCross = await app.inject({
        method: 'GET',
        url: `/api/scans/${SCAN_A_ID}/logs/stream`,
        headers: { authorization: `Bearer ${tokenB}` },
      });
      expect([403, 404]).toContain(streamCross.statusCode);
      expect(queueService.subscribeScanLogs).not.toHaveBeenCalled();

      const jobLogCross = await app.inject({
        method: 'GET',
        url: `/api/scans/${SCAN_A_ID}/jobs/semgrep/logs`,
        headers: { authorization: `Bearer ${tokenB}` },
      });
      expect([403, 404]).toContain(jobLogCross.statusCode);
      expect(jobLogCross.body).not.toContain('private-scan-log');

      // Owner and admin can still access
      const jobLogOwner = await app.inject({
        method: 'GET',
        url: `/api/scans/${SCAN_A_ID}/jobs/semgrep/logs`,
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(jobLogOwner.statusCode).toBe(200);
      expect(jobLogOwner.json().log).toBe('private-scan-log');

      const detailAdmin = await app.inject({
        method: 'GET',
        url: `/api/scans/${SCAN_A_ID}`,
        headers: { authorization: `Bearer ${tokenAdmin}` },
      });
      expect(detailAdmin.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('blocks POST /api/scans with another user credentialId or embedded credentials in repoUrl', async () => {
    const store = makeStore();
    const { app, queueService, tokenA, tokenB } = await buildApp(store);
    try {
      const crossCred = await app.inject({
        method: 'POST',
        url: '/api/scans',
        headers: { authorization: `Bearer ${tokenB}` },
        payload: {
          repoUrl: 'https://github.com/acme/other-repo.git',
          branch: 'main',
          credentialId: CRED_A_ID,
        },
      });
      expect([403, 404]).toContain(crossCred.statusCode);
      expect(queueService.enqueueScan).not.toHaveBeenCalled();

      const embeddedCred = await app.inject({
        method: 'POST',
        url: '/api/scans',
        headers: { authorization: `Bearer ${tokenA}` },
        payload: {
          repoUrl: 'https://user:secret@github.com/acme/other-repo.git',
          branch: 'main',
        },
      });
      expect(embeddedCred.statusCode).toBe(400);
      expect(queueService.enqueueScan).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('reads job logs whose jobName has consecutive special characters using the same sanitizeFileSegment rule as worker', async () => {
    const store = makeStore();
    // Filter scanJobs by jobName as well in this test via a dedicated store with only the special job
    store.scanJobs = [
      {
        id: 'job-a-2',
        scanId: SCAN_A_ID,
        jobName: 'build / test',
        status: 'completed',
        exitCode: 0,
      },
    ];
    const { app, tokenA } = await buildApp(store);
    try {
      const res = await app.inject({
        method: 'GET',
        url: `/api/scans/${SCAN_A_ID}/jobs/${encodeURIComponent('build / test')}/logs`,
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().log).toBe('special-job-log');
    } finally {
      await app.close();
    }
  });

  it('unsubscribes Redis subscriber when SSE client disconnects before subscribeScanLogs resolves', async () => {
    const store = makeStore();
    const { app, queueService, tokenA } = await buildApp(store);

    const unsubscribe = vi.fn(async () => undefined);
    let resolveSubscribe: ((fn: () => Promise<void>) => void) | undefined;
    const subscribeStarted = new Promise<void>((resolve) => {
      vi.mocked(queueService.subscribeScanLogs).mockImplementationOnce(() => {
        resolve();
        return new Promise<() => Promise<void>>((res) => {
          resolveSubscribe = res;
        });
      });
    });

    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const req = http.get(`${address}/api/scans/${SCAN_A_ID}/logs/stream`, {
        headers: { authorization: `Bearer ${tokenA}` },
      });
      req.on('error', () => {
        // Expected when destroying the client socket mid-stream
      });

      await subscribeStarted;
      // Client disconnects while subscribeScanLogs is still pending
      req.destroy();
      await new Promise((r) => setTimeout(r, 30));

      resolveSubscribe?.(unsubscribe);
      await new Promise((r) => setTimeout(r, 30));

      expect(unsubscribe).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });

  it('returns scan jobs ordered deterministically by jobOrder', async () => {
    const store = makeStore();
    store.scanJobs = [
      {
        id: 'job-3',
        scanId: SCAN_A_ID,
        stage: 'report',
        jobName: 'merge-report',
        jobOrder: 2,
        status: 'pending',
        exitCode: null,
      },
      {
        id: 'job-1',
        scanId: SCAN_A_ID,
        stage: 'sast',
        jobName: 'semgrep-sast',
        jobOrder: 0,
        status: 'success',
        exitCode: 0,
      },
      {
        id: 'job-2',
        scanId: SCAN_A_ID,
        stage: 'sca',
        jobName: 'trivy-fs',
        jobOrder: 1,
        status: 'running',
        exitCode: null,
      },
    ];
    const { app, tokenA } = await buildApp(store);
    try {
      const res = await app.inject({
        method: 'GET',
        url: `/api/scans/${SCAN_A_ID}`,
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { jobs: Array<{ jobName: string; jobOrder?: number }> };
      expect(body.jobs.map((j) => j.jobName)).toEqual([
        'semgrep-sast',
        'trivy-fs',
        'merge-report',
      ]);
    } finally {
      await app.close();
    }
  });
});
