import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
/** Trivy publishes a new database about once a day. */
const REFRESH_AFTER_MS = 24 * HOUR_MS;
/** Without a successful update, older data than this would hide too many new vulnerabilities. */
const MAX_AGE_MS = 7 * 24 * HOUR_MS;
const RETRY_AFTER_FAILURE_MS = 15 * MINUTE_MS;
/** Jobs that started on the previous version may still open it for this long. */
const KEEP_SUPERSEDED_MS = 2 * HOUR_MS;
const ABANDONED_DOWNLOAD_MS = HOUR_MS;

/** Where job containers see the shared database. Always mounted read-only. */
export const TRIVY_DB_MOUNT_PATH = '/trivy-db';
/** The cache directory existing templates already pass to Trivy. */
const JOB_CACHE_DIR = '/workspace/.trivy-cache';

export interface TrivyDbVersion {
  /** Directory inside the shared volume. */
  subpath: string;
  downloadedAt: number;
  /** True when it is due for an update that did not succeed. */
  stale: boolean;
}

export interface TrivyDbStoreOptions {
  /** The shared volume as the worker sees it. */
  dir: string;
  /** Fills the given directory inside the volume, or throws. */
  download: (subpath: string) => Promise<void>;
  now?: () => number;
  onError?: (message: string) => void;
}

/**
 * One vulnerability database shared by all scans. Every download goes to its own directory and
 * becomes visible through a rename, so a running job never sees a database change.
 */
export class TrivyDbStore {
  private pending: Promise<void> | undefined;
  private lastFailureAt: number | undefined;
  private readonly now: () => number;

  constructor(private readonly options: TrivyDbStoreOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Returns a usable database, updating it first when due, or undefined when there is none. */
  async acquire(signal?: AbortSignal): Promise<TrivyDbVersion | undefined> {
    if (!(await this.isFresh()) && !this.recentlyFailed()) {
      this.pending ??= this.update().finally(() => {
        this.pending = undefined;
      });
      await untilAborted(this.pending, signal);
      if (signal?.aborted) {
        return undefined;
      }
    }

    const downloadedAt = (await this.versions()).at(-1);
    if (downloadedAt === undefined) {
      return undefined;
    }
    const age = this.now() - downloadedAt;
    return age < MAX_AGE_MS
      ? { subpath: `db-${downloadedAt}`, downloadedAt, stale: age >= REFRESH_AFTER_MS }
      : undefined;
  }

  /** Removes superseded databases and downloads abandoned by a stopped worker. */
  async prune(): Promise<void> {
    const versions = await this.versions();
    for (const [index, version] of versions.entries()) {
      const successor = versions[index + 1];
      if (successor !== undefined && this.now() - successor >= KEEP_SUPERSEDED_MS) {
        await this.remove(`db-${version}`);
      }
    }
    for (const name of await readdir(this.options.dir)) {
      if (!name.startsWith('tmp-')) {
        continue;
      }
      const info = await stat(join(this.options.dir, name)).catch(() => undefined);
      if (info && this.now() - info.mtimeMs >= ABANDONED_DOWNLOAD_MS) {
        await this.remove(name);
      }
    }
  }

  private async update(): Promise<void> {
    // Another scan may have finished an update since the caller looked.
    if (await this.isFresh()) {
      return;
    }
    const temp = `tmp-${randomUUID()}`;
    try {
      await mkdir(join(this.options.dir, temp), { recursive: true });
      await this.options.download(temp);
      await assertComplete(join(this.options.dir, temp));
      await rename(join(this.options.dir, temp), join(this.options.dir, `db-${this.now()}`));
      this.lastFailureAt = undefined;
      await this.prune();
    } catch (err) {
      this.lastFailureAt = this.now();
      await this.remove(temp);
      this.options.onError?.(err instanceof Error ? err.message : String(err));
    }
  }

  private async isFresh(): Promise<boolean> {
    const newest = (await this.versions()).at(-1);
    return newest !== undefined && this.now() - newest < REFRESH_AFTER_MS;
  }

  private recentlyFailed(): boolean {
    return (
      this.lastFailureAt !== undefined &&
      this.now() - this.lastFailureAt < RETRY_AFTER_FAILURE_MS
    );
  }

  /** Download times of the complete databases, oldest first. */
  private async versions(): Promise<number[]> {
    const names = await readdir(this.options.dir).catch(() => [] as string[]);
    return names
      .map((name) => /^db-(\d+)$/.exec(name)?.[1])
      .filter((value) => value !== undefined)
      .map(Number)
      .sort((a, b) => a - b);
  }

  private async remove(name: string): Promise<void> {
    await rm(join(this.options.dir, name), { recursive: true, force: true }).catch(
      () => undefined,
    );
  }
}

async function assertComplete(dir: string): Promise<void> {
  try {
    JSON.parse(await readFile(join(dir, 'db', 'metadata.json'), 'utf8'));
    if ((await stat(join(dir, 'db', 'trivy.db'))).size > 0) {
      return;
    }
  } catch {
    // Reported below
  }
  throw new Error('The downloaded Trivy database is incomplete');
}

async function untilAborted(work: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    return work;
  }
  let onAbort: () => void = () => undefined;
  const aborted = new Promise<void>((resolve) => {
    onAbort = resolve;
    if (signal.aborted) {
      resolve();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
  try {
    await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * Settings that choose another source, or ask for a download. Sharing would silently ignore them,
 * or fail because Trivy rejects the combination.
 */
const OWN_SOURCE_SETTINGS =
  /\bTRIVY_(?:CACHE_DIR|DB_REPOSITORY|(?:CHECKS|POLICY)_BUNDLE_REPOSITORY|DOWNLOAD_DB_ONLY)=|--(?:db-repository|(?:checks|policy)-bundle-repository|download-db-only)\b/;
const FORCED_UPDATE_SETTINGS =
  /(?:\bTRIVY_SKIP_(?:DB|CHECK|POLICY)_UPDATE|--skip-(?:db|check|policy)-update)=["']?(?:false|0)\b/i;

/** Whether a job runs the official Trivy image and leaves the choice of database to us. */
export function usesSharedTrivyDb(job: {
  image: string;
  commands: string[];
  env: Record<string, string>;
}): boolean {
  if (!/^(?:docker\.io\/)?aquasec\/trivy(?:[:@]|$)/.test(job.image)) {
    return false;
  }
  const script = job.commands.join('\n');
  const settings = [
    ...Object.entries(job.env)
      .filter(([, value]) => value)
      .map(([name, value]) => `${name}=${value}`),
    script,
  ];
  if (settings.some((text) => OWN_SOURCE_SETTINGS.test(text) || FORCED_UPDATE_SETTINGS.test(text))) {
    return false;
  }
  const cacheDirs = [...script.matchAll(/--cache-dir[=\s]+(\S+)/g)].map((match) =>
    match[1]!.replace(/["']/g, ''),
  );
  return cacheDirs.every((dir) => dir === JOB_CACHE_DIR);
}

export interface TrivyJobPlan {
  env: Record<string, string>;
  beforeScript: string[];
  afterScript: string[];
  notice: string;
}

/**
 * The cache directory itself stays writable inside the job's own workspace, because Trivy also
 * keeps scan results and, for Java projects, a second database there.
 */
export function planTrivyJob(version: TrivyDbVersion | undefined): TrivyJobPlan {
  if (!version) {
    return {
      env: { TRIVY_CACHE_DIR: JOB_CACHE_DIR },
      beforeScript: [],
      afterScript: [],
      notice: '[trivy db] shared database unavailable; this job downloads its own\n',
    };
  }
  const downloaded = new Date(version.downloadedAt).toISOString();
  return {
    env: {
      TRIVY_CACHE_DIR: JOB_CACHE_DIR,
      TRIVY_SKIP_DB_UPDATE: 'true',
      TRIVY_SKIP_CHECK_UPDATE: 'true',
    },
    beforeScript: [
      `rm -rf ${JOB_CACHE_DIR}`,
      `mkdir ${JOB_CACHE_DIR}`,
      `ln -s ${TRIVY_DB_MOUNT_PATH}/db ${TRIVY_DB_MOUNT_PATH}/policy ${JOB_CACHE_DIR}/`,
    ],
    afterScript: [`rm -rf ${JOB_CACHE_DIR}`],
    notice: version.stale
      ? `[trivy db] WARNING: update failed; using the shared database downloaded ${downloaded}\n`
      : `[trivy db] shared database downloaded ${downloaded}\n`,
  };
}

/** Fixed commands of the update container; nothing in them comes from users or repositories. */
export const TRIVY_DB_UPDATE_SCRIPT = [
  'mkdir /tmp/probe',
  // A configuration file makes Trivy fetch the misconfiguration checks as well
  "echo 'FROM scratch' > /tmp/probe/Dockerfile",
  'trivy fs --quiet --cache-dir /workspace --scanners vuln,misconfig --format json --output /tmp/probe.json /tmp/probe',
  'rm -rf /workspace/fanal',
];
