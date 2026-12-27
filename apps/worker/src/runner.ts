import { PassThrough } from 'node:stream';
import Docker from 'dockerode';
import type { Redis } from 'ioredis';
import { TRIVY_DB_MOUNT_PATH } from './trivy-db.js';

const MAX_LOG_BYTES = 10 * 1024 * 1024; // 10 MB
const TRUNCATION_NOTICE = '\n[LOG TRUNCATED AT 10MB]\n';
const SCAN_LABEL_KEY = 'scanner.scan-id';
// After a job timeout, wait this long for Docker to report the container exit
// before finalizing the job anyway.
const TIMEOUT_KILL_GRACE_MS = 15_000;

export interface RunJobContainerOptions {
  docker?: Docker;
  dockerProxyHost: string;
  egressProxyUrl: string;
  networkName?: string;
  scanId: string;
  jobName: string;
  image: string;
  entrypoint?: string[];
  workspaceDir: string;
  workspaceVolumeName?: string;
  workspaceSubpath?: string;
  /** Shared vulnerability database, always mounted read-only at a fixed path. */
  trivyDb?: { volumeName: string; subpath: string };
  beforeScript?: string[];
  script: string[];
  afterScript?: string[];
  env?: Record<string, string>;
  memoryMb?: number;
  cpuLimit?: number;
  timeoutSec?: number;
  secretsToMask?: string[];
  redisPub?: Redis;
  abortSignal?: AbortSignal;
  /** Fallback poll interval for container exit detection (default 3000ms). */
  exitPollMs?: number;
}

export interface RunJobContainerResult {
  exitCode: number;
  timedOut: boolean;
  cancelled: boolean;
  log: string;
}

export function createDockerClient(dockerProxyHost: string): Docker {
  const normalized = /^https?:\/\//i.test(dockerProxyHost)
    ? dockerProxyHost
    : `http://${dockerProxyHost}`;
  const parsed = new URL(normalized);
  const protocol: 'http' | 'https' =
    parsed.protocol === 'https:' ? 'https' : 'http';
  const port = parsed.port
    ? Number.parseInt(parsed.port, 10)
    : protocol === 'https'
      ? 2376
      : 2375;

  return new Docker({
    protocol,
    host: parsed.hostname,
    port,
  });
}

export function maskSecrets(input: string, secrets: string[]): string {
  if (!input || secrets.length === 0) {
    return input;
  }

  let output = input;
  for (const secret of secrets) {
    if (!secret || secret.length < 4) {
      continue;
    }
    output = output.split(secret).join('[MASKED]');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) {
      output = output.split(encoded).join('[MASKED]');
    }
  }
  return output;
}

export function buildShellScript(
  beforeScript: string[],
  script: string[],
  afterScript: string[],
): string {
  const mainCommands = [...beforeScript, ...script].filter(
    (cmd) => cmd.trim().length > 0,
  );
  const cleanupCommands = afterScript.filter((cmd) => cmd.trim().length > 0);

  if (cleanupCommands.length === 0) {
    return ['set -e', ...mainCommands].join('\n');
  }

  // In POSIX sh, placing a subshell on the left of `||` disables `set -e`
  // inside that subshell. Disable errexit in the outer shell, enable `set -e`
  // inside the subshell, then capture `$?` directly before running after_script.
  return [
    'set +e',
    '(',
    'set -e',
    ...mainCommands,
    ')',
    'EXIT_CODE=$?',
    ...cleanupCommands,
    'exit $EXIT_CODE',
  ].join('\n');
}

async function ensureImagePresent(docker: Docker, image: string): Promise<void> {
  try {
    await docker.getImage(image).inspect();
    return;
  } catch {
    // Image not present locally; pull via Docker proxy
  }

  const stream = await docker.pull(image);
  await new Promise<void>((resolve, reject) => {
    docker.modem.followProgress(stream, (err: Error | null) => {
      if (err) {
        reject(err);
      } else {
        resolve();
      }
    });
  });
}

async function pollContainerExit(
  container: Docker.Container,
  intervalMs: number,
  isStopped: () => boolean,
): Promise<{ StatusCode?: number }> {
  while (!isStopped()) {
    await new Promise<void>((resolve) => setTimeout(resolve, intervalMs));
    if (isStopped()) {
      break;
    }
    try {
      const info = await container.inspect();
      if (info?.State && info.State.Running === false) {
        return { StatusCode: info.State.ExitCode ?? 1 };
      }
    } catch {
      // Transient proxy error or container already removed: keep polling (wait() or the timeout decides).
    }
  }
  return {};
}

export async function runJobContainer(
  options: RunJobContainerOptions,
): Promise<RunJobContainerResult> {
  if (options.abortSignal?.aborted) {
    return {
      exitCode: 130,
      timedOut: false,
      cancelled: true,
      log: '',
    };
  }

  const docker = options.docker ?? createDockerClient(options.dockerProxyHost);
  const secrets = (options.secretsToMask ?? []).filter(
    (value) => typeof value === 'string' && value.length >= 4,
  );

  await ensureImagePresent(docker, options.image);

  const memoryMb = Math.max(64, options.memoryMb ?? 1024);
  const cpuLimit = Math.max(0.25, options.cpuLimit ?? 1);
  const timeoutSec = Math.max(10, options.timeoutSec ?? 600);

  const envMap: Record<string, string> = {
    // Job containers run with ReadonlyRootfs: true and a writable /tmp tmpfs.
    // Point HOME/XDG/tool caches at /tmp so scanners (Semgrep, Trivy, Gitleaks)
    // do not fail with EROFS when writing settings or cache files.
    HOME: '/tmp',
    XDG_CACHE_HOME: '/tmp/.cache',
    XDG_CONFIG_HOME: '/tmp/.config',
    SEMGREP_SETTINGS_FILE: '/tmp/semgrep-settings.yml',
    ...(options.env ?? {}),
    HTTP_PROXY: options.egressProxyUrl,
    HTTPS_PROXY: options.egressProxyUrl,
    http_proxy: options.egressProxyUrl,
    https_proxy: options.egressProxyUrl,
    NO_PROXY: 'localhost,127.0.0.1,sonarqube',
    no_proxy: 'localhost,127.0.0.1,sonarqube',
  };
  const envList = Object.entries(envMap).map(([key, val]) => `${key}=${val}`);

  const shellScript = buildShellScript(
    options.beforeScript ?? [],
    options.script,
    options.afterScript ?? [],
  );

  // When worker runs inside Docker (DooD), bind-mounting a path inside the worker container
  // points the Docker daemon at an empty host path. Mount the shared named volume with an
  // isolated per-scan Subpath instead so both worker and job containers see the same files.
  const useVolumeSubpath = Boolean(
    options.workspaceVolumeName && options.workspaceSubpath,
  );
  const trivyDbMounts = options.trivyDb
    ? [
        {
          Type: 'volume' as const,
          Source: options.trivyDb.volumeName,
          Target: TRIVY_DB_MOUNT_PATH,
          ReadOnly: true,
          VolumeOptions: { Subpath: options.trivyDb.subpath },
        } as Docker.MountSettings,
      ]
    : [];
  const workspaceHostConfig = useVolumeSubpath
    ? {
        Mounts: [
          {
            Type: 'volume' as const,
            Source: options.workspaceVolumeName!,
            Target: '/workspace',
            ReadOnly: false,
            VolumeOptions: {
              Subpath: options.workspaceSubpath!,
            },
          } as Docker.MountSettings,
          ...trivyDbMounts,
        ],
      }
    : {
        Binds: [`${options.workspaceDir}:/workspace:rw`],
        ...(trivyDbMounts.length > 0 ? { Mounts: trivyDbMounts } : {}),
      };

  const containerCreateOptions: Docker.ContainerCreateOptions = {
    Image: options.image,
    ...(options.entrypoint ? { Entrypoint: options.entrypoint } : {}),
    Cmd: ['sh', '-c', shellScript],
    WorkingDir: '/workspace',
    Tty: false,
    AttachStdout: true,
    AttachStderr: true,
    OpenStdin: false,
    Env: envList,
    Labels: {
      [SCAN_LABEL_KEY]: options.scanId,
      'scanner.job-name': options.jobName,
      'scanner.created-at': String(Date.now()),
    },
    HostConfig: {
      ...workspaceHostConfig,
      Privileged: false,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges:true'],
      ReadonlyRootfs: true,
      Tmpfs: {
        '/tmp': 'rw,noexec,nosuid,size=512m',
      },
      Memory: memoryMb * 1024 * 1024,
      NanoCpus: Math.floor(cpuLimit * 1_000_000_000),
      PidsLimit: 512,
      ...(options.networkName ? { NetworkMode: options.networkName } : {}),
    },
  };

  // dockerode sets path '/containers/create?', causing docker-modem to serialize
  // the entire options object (including Env secrets) into the URL query string
  // unless _query and _body are provided explicitly. Keep the query empty so
  // secrets are sent only in the JSON request body and never logged by docker-proxy.
  const container = await docker.createContainer({
    _query: {},
    _body: containerCreateOptions,
  } as unknown as Docker.ContainerCreateOptions);

  const channel = `scan-logs:${options.scanId}`;
  const logChunks: Buffer[] = [];
  let accumulatedBytes = 0;
  let truncated = false;
  let timedOut = false;
  let cancelled = false;
  let stopPolling = false;
  let timeoutHandle: NodeJS.Timeout | undefined;
  let graceHandle: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;

  const handleChunk = (streamName: 'stdout' | 'stderr', raw: Buffer): void => {
    const masked = maskSecrets(raw.toString('utf8'), secrets);
    const maskedBuf = Buffer.from(masked, 'utf8');

    if (options.redisPub) {
      void options.redisPub
        .publish(
          channel,
          JSON.stringify({
            type: 'log',
            scanId: options.scanId,
            jobName: options.jobName,
            stream: streamName,
            chunk: masked,
            timestamp: new Date().toISOString(),
          }),
        )
        .catch(() => {
          // Best-effort log streaming
        });
    }

    if (truncated) {
      return;
    }

    const remaining = MAX_LOG_BYTES - accumulatedBytes;
    if (maskedBuf.length <= remaining) {
      logChunks.push(maskedBuf);
      accumulatedBytes += maskedBuf.length;
    } else {
      if (remaining > 0) {
        logChunks.push(maskedBuf.subarray(0, remaining));
        accumulatedBytes += remaining;
      }
      logChunks.push(Buffer.from(TRUNCATION_NOTICE, 'utf8'));
      truncated = true;
    }
  };

  try {
    const attachStream = await container.attach({
      stream: true,
      stdout: true,
      stderr: true,
    });

    const stdoutStream = new PassThrough();
    const stderrStream = new PassThrough();

    stdoutStream.on('data', (chunk: Buffer) => handleChunk('stdout', chunk));
    stderrStream.on('data', (chunk: Buffer) => handleChunk('stderr', chunk));

    docker.modem.demuxStream(attachStream, stdoutStream, stderrStream);

    await container.start();

    // Resolves once the container is known to have exited. On timeout or cancel,
    // a grace timer forces completion so a hung Docker `wait` call (observed behind
    // the socket proxy) cannot leave the job stuck in `running` forever.
    let forceFinish: () => void = () => undefined;
    const forcedExit = new Promise<{ StatusCode?: number }>((resolve) => {
      forceFinish = () => resolve({});
    });

    const stopOrKillContainer = (stopGraceSec: number): void => {
      if (!graceHandle) {
        graceHandle = setTimeout(forceFinish, TIMEOUT_KILL_GRACE_MS);
      }
      void (async () => {
        try {
          await container.stop({ t: stopGraceSec });
        } catch {
          try {
            await container.kill();
          } catch {
            // Container may already have exited
          }
        }
      })();
    };

    onAbort = () => {
      if (cancelled) {
        return;
      }
      cancelled = true;
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
        timeoutHandle = undefined;
      }
      stopOrKillContainer(2);
    };

    if (options.abortSignal) {
      if (options.abortSignal.aborted) {
        onAbort();
      } else {
        options.abortSignal.addEventListener('abort', onAbort, { once: true });
      }
    }

    if (!cancelled) {
      timeoutHandle = setTimeout(() => {
        if (cancelled) {
          return;
        }
        timedOut = true;
        stopOrKillContainer(5);
      }, timeoutSec * 1000);
    }

    const waitPromise = container.wait() as Promise<{ StatusCode?: number }>;
    waitPromise.catch(() => undefined);
    // wait() is one long HTTP request; docker-proxy (haproxy) drops idle connections
    // after ~10 min so it can hang on long jobs. Poll inspect() as a fallback.
    const pollPromise = pollContainerExit(container, options.exitPollMs ?? 3000, () => stopPolling);
    pollPromise.catch(() => undefined);
    const waitResult = await Promise.race([waitPromise, pollPromise, forcedExit]);
    stopPolling = true;
    const exitCode = cancelled
      ? 130
      : timedOut
        ? 124
        : (waitResult.StatusCode ?? 1);

    // Give demuxed streams a brief tick to flush trailing output
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    return {
      exitCode,
      timedOut,
      cancelled,
      log: Buffer.concat(logChunks).toString('utf8'),
    };
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
    if (graceHandle) {
      clearTimeout(graceHandle);
    }
    if (options.abortSignal && onAbort) {
      options.abortSignal.removeEventListener('abort', onAbort);
    }
    try {
      await container.remove({ force: true });
    } catch {
      // Ignore if already removed
    }
  }
}

export async function removeScanContainers(
  docker: Docker,
  scanId: string,
): Promise<number> {
  const containers = await docker.listContainers({
    all: true,
    filters: {
      label: [`${SCAN_LABEL_KEY}=${scanId}`],
    },
  });

  let removed = 0;
  for (const info of containers) {
    try {
      await docker.getContainer(info.Id).remove({ force: true });
      removed += 1;
    } catch {
      // Ignore containers already removed
    }
  }
  return removed;
}

export async function cleanupOrphanContainers(
  docker: Docker,
  maxAgeMs = 30 * 60 * 1000,
): Promise<number> {
  const containers = await docker.listContainers({
    all: true,
    filters: {
      label: [SCAN_LABEL_KEY],
    },
  });

  const nowMs = Date.now();
  let removed = 0;

  for (const info of containers) {
    const createdAtMs = info.Created * 1000;
    const isExited = info.State !== 'running';
    const isStale = nowMs - createdAtMs >= maxAgeMs;

    if (isExited || isStale) {
      try {
        await docker.getContainer(info.Id).remove({ force: true });
        removed += 1;
      } catch {
        // Ignore if container disappeared concurrently
      }
    }
  }

  return removed;
}
