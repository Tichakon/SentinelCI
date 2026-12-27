import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { planTrivyJob, TrivyDbStore, usesSharedTrivyDb } from './trivy-db.js';

const HOUR = 60 * 60 * 1000;
const START = Date.parse('2026-12-27T00:00:00Z');

let dir: string;
let now: number;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'trivy-db-test-'));
  now = START;
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function fill(subpath: string): Promise<void> {
  await mkdir(join(dir, subpath, 'db'), { recursive: true });
  await writeFile(join(dir, subpath, 'db', 'trivy.db'), 'data');
  await writeFile(join(dir, subpath, 'db', 'metadata.json'), '{"Version":2}');
}

function makeStore(download = vi.fn(fill)) {
  return { download, store: new TrivyDbStore({ dir, download, now: () => now }) };
}

describe('TrivyDbStore', () => {
  it('downloads once and reuses the database for a day', async () => {
    const { store, download } = makeStore();
    const first = await store.acquire();
    now += 23 * HOUR;
    const second = await store.acquire();
    expect(download).toHaveBeenCalledTimes(1);
    expect(first).toEqual({ subpath: `db-${START}`, downloadedAt: START, stale: false });
    expect(second).toEqual(first);
  });

  it('shares one download between scans that start together', async () => {
    const { store, download } = makeStore();
    const [a, b] = await Promise.all([store.acquire(), store.acquire()]);
    expect(download).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
  });

  it('downloads into a new directory after a day and leaves the old one for running jobs', async () => {
    const { store } = makeStore();
    await store.acquire();
    now += 25 * HOUR;
    const next = await store.acquire();
    expect(next?.subpath).toBe(`db-${now}`);
    expect((await readdir(dir)).sort()).toEqual([`db-${START}`, `db-${now}`].sort());

    now += 3 * HOUR;
    await store.prune();
    expect(await readdir(dir)).toEqual([next!.subpath]);
  });

  it('keeps using the previous database for up to 7 days when updates fail', async () => {
    const download = vi.fn(fill);
    const { store } = makeStore(download);
    await store.acquire();
    download.mockRejectedValue(new Error('offline'));

    now += 2 * 24 * HOUR;
    expect(await store.acquire()).toEqual({
      subpath: `db-${START}`,
      downloadedAt: START,
      stale: true,
    });

    now += 6 * 24 * HOUR;
    expect(await store.acquire()).toBeUndefined();
  });

  it('does not retry a failed download on every scan', async () => {
    const { store, download } = makeStore(vi.fn().mockRejectedValue(new Error('offline')));
    expect(await store.acquire()).toBeUndefined();
    expect(await store.acquire()).toBeUndefined();
    expect(download).toHaveBeenCalledTimes(1);
    now += 16 * 60 * 1000;
    await store.acquire();
    expect(download).toHaveBeenCalledTimes(2);
  });

  it('never offers an incomplete download', async () => {
    const { store } = makeStore(
      vi.fn(async (subpath: string) => {
        await mkdir(join(dir, subpath, 'db'), { recursive: true });
        await writeFile(join(dir, subpath, 'db', 'trivy.db'), 'partial');
      }),
    );
    expect(await store.acquire()).toBeUndefined();
    expect(await readdir(dir)).toEqual([]);
  });

  it('finds the database again after a restart and removes abandoned downloads', async () => {
    await makeStore().store.acquire();
    await mkdir(join(dir, 'tmp-old'));
    await utimes(join(dir, 'tmp-old'), new Date(START - 2 * HOUR), new Date(START - 2 * HOUR));
    const { store, download } = makeStore();
    await store.prune();
    expect((await store.acquire())?.subpath).toBe(`db-${START}`);
    expect(download).not.toHaveBeenCalled();
    expect(await readdir(dir)).toEqual([`db-${START}`]);
  });

  it('stops waiting when the scan is cancelled, without stopping the download', async () => {
    let finish!: () => void;
    const { store } = makeStore(
      vi.fn(async (subpath: string) => {
        await new Promise<void>((resolve) => (finish = resolve));
        await fill(subpath);
      }),
    );
    const controller = new AbortController();
    const cancelled = store.acquire(controller.signal);
    const other = store.acquire();
    await vi.waitFor(() => expect(finish).toBeDefined());
    controller.abort();
    expect(await cancelled).toBeUndefined();
    finish();
    expect((await other)?.subpath).toBe(`db-${START}`);
  });
});

describe('usesSharedTrivyDb', () => {
  const job = (image: string, script: string[], variables: Record<string, string> = {}) =>
    usesSharedTrivyDb({ image, commands: script, env: variables });

  it('applies to the official Trivy image only', () => {
    expect(job('aquasec/trivy:latest', ['trivy fs .'])).toBe(true);
    expect(job('docker.io/aquasec/trivy@sha256:abc', ['trivy fs .'])).toBe(true);
    expect(job('evil/aquasec/trivy:latest', ['trivy fs .'])).toBe(false);
    expect(job('aquasec/trivy-evil:latest', ['trivy fs .'])).toBe(false);
    expect(job('python:3.12-alpine', ['trivy fs .'])).toBe(false);
  });

  it('works with the cache directory existing templates use', () => {
    const image = 'aquasec/trivy:latest';
    expect(job(image, ['trivy fs --cache-dir /workspace/.trivy-cache .'])).toBe(true);
    expect(job(image, ['trivy fs --cache-dir="/workspace/.trivy-cache" .'])).toBe(true);
  });

  it('leaves jobs alone that manage their own database', () => {
    const image = 'aquasec/trivy:latest';
    expect(job(image, ['trivy fs --cache-dir /tmp/c .'])).toBe(false);
    expect(job(image, ['trivy fs --cache-dir /workspace/.trivy-cache2 .'])).toBe(false);
    expect(job(image, ['trivy fs --db-repository registry.local/db .'])).toBe(false);
    expect(job(image, ['trivy image --download-db-only'])).toBe(false);
    expect(job(image, ['trivy fs .'], { TRIVY_CACHE_DIR: '/tmp/c' })).toBe(false);
    expect(job(image, ['trivy fs .'], { TRIVY_DB_REPOSITORY: 'registry.local/db' })).toBe(false);
  });
});

describe('usesSharedTrivyDb with settings the shared database would override', () => {
  const image = 'aquasec/trivy:latest';
  const scan = 'trivy fs --cache-dir /workspace/.trivy-cache .';
  const viaVariables = (env: Record<string, string>) =>
    usesSharedTrivyDb({ image, commands: [scan], env });
  const viaScript = (line: string) =>
    usesSharedTrivyDb({ image, commands: [line, scan], env: {} });

  it.each([
    ['TRIVY_CHECKS_BUNDLE_REPOSITORY', 'registry.local/checks'],
    ['TRIVY_POLICY_BUNDLE_REPOSITORY', 'registry.local/checks'],
    ['TRIVY_DB_REPOSITORY', 'registry.local/db'],
    ['TRIVY_DOWNLOAD_DB_ONLY', 'true'],
    ['TRIVY_SKIP_DB_UPDATE', 'false'],
    ['TRIVY_SKIP_CHECK_UPDATE', 'false'],
  ])('lets the job use its own database for %s=%s', (name, value) => {
    expect(viaVariables({ [name]: value })).toBe(false);
    expect(viaScript(`export ${name}=${value}`)).toBe(false);
    expect(viaScript(`export ${name}="${value}"`)).toBe(false);
  });

  it.each([
    '--checks-bundle-repository registry.local/checks',
    '--policy-bundle-repository=registry.local/checks',
    '--skip-db-update=false',
    '--skip-check-update=false',
  ])('lets the job use its own database for %s', (flag) => {
    expect(viaScript(`trivy fs ${flag} .`)).toBe(false);
  });

  it('still shares the database when nothing conflicts', () => {
    expect(viaVariables({ TRIVY_SKIP_DB_UPDATE: 'true', TRIVY_DB: 'x' })).toBe(true);
    expect(viaVariables({ TRIVY_SEVERITY: 'HIGH', TRIVY_JAVA_DB_REPOSITORY: 'r' })).toBe(true);
    expect(viaScript('trivy fs --skip-db-update .')).toBe(true);
    expect(viaScript('export TRIVY_SKIP_DB_UPDATE=true')).toBe(true);
  });
});

describe('planTrivyJob', () => {
  it('links the shared database into the cache directory and skips downloads', () => {
    const plan = planTrivyJob({ subpath: 'db-1', downloadedAt: START, stale: false });
    expect(plan.env).toEqual({
      TRIVY_CACHE_DIR: '/workspace/.trivy-cache',
      TRIVY_SKIP_DB_UPDATE: 'true',
      TRIVY_SKIP_CHECK_UPDATE: 'true',
    });
    expect(plan.beforeScript.join('\n')).toContain('/trivy-db/db');
    expect(plan.notice).toContain('2026-12-27');
  });

  it('warns when the database is old, and falls back to a download without one', () => {
    expect(planTrivyJob({ subpath: 'db-1', downloadedAt: START, stale: true }).notice).toContain(
      'WARNING',
    );
    const fallback = planTrivyJob(undefined);
    expect(fallback.env).toEqual({ TRIVY_CACHE_DIR: '/workspace/.trivy-cache' });
    expect(fallback.beforeScript).toEqual([]);
  });
});
