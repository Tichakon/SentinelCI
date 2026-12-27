import { PassThrough } from 'node:stream';
import Docker from 'dockerode';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildShellScript, runJobContainer } from './runner.js';

/**
 * Minimal fake of the dockerode surface used by runJobContainer.
 * `waitNeverResolves` simulates the observed production hang: the container
 * is killed on timeout, but `container.wait()` never settles, so the worker
 * never finalizes the job (it stays `running` forever).
 */
function fakeDocker(options: {
  waitNeverResolves: boolean;
  /** Successive container.inspect() results; the last one repeats. */
  inspectStates?: Array<{ Running: boolean; ExitCode?: number }>;
}) {
  const states = options.inspectStates ?? [];
  let inspectCall = 0;
  const container = {
    attach: vi.fn(async () => new PassThrough()),
    start: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    kill: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    inspect: vi.fn(async () => {
      if (states.length === 0) {
        return { State: { Running: true } };
      }
      const state = states[Math.min(inspectCall, states.length - 1)];
      inspectCall += 1;
      return { State: state };
    }),
    wait: vi.fn(() =>
      options.waitNeverResolves
        ? new Promise<never>(() => undefined)
        : Promise.resolve({ StatusCode: 0 }),
    ),
  };
  const docker = {
    getImage: vi.fn(() => ({ inspect: vi.fn(async () => ({})) })),
    pull: vi.fn(),
    modem: {
      demuxStream: vi.fn(),
      followProgress: vi.fn(),
    },
    createContainer: vi.fn(async () => container),
  };
  return { docker: docker as unknown as Docker, container };
}

const baseOptions = {
  dockerProxyHost: 'unused',
  egressProxyUrl: 'http://egress:3128',
  scanId: '11111111-1111-1111-1111-111111111111',
  jobName: 'sonarqube-scan',
  image: 'sonarsource/sonar-scanner-cli:latest',
  workspaceDir: '/tmp/ws',
  script: ['sleep 999'],
  timeoutSec: 10,
};

describe('runJobContainer timeout handling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('finalizes as timed out even when container.wait() never resolves after the kill', async () => {
    const { docker, container } = fakeDocker({ waitNeverResolves: true });

    const pending = runJobContainer({ ...baseOptions, docker });
    // timeoutSec (10s) plus a generous grace period for the kill to take effect.
    await vi.advanceTimersByTimeAsync(10_000 + 120_000);

    await expect(pending).resolves.toMatchObject({ timedOut: true, exitCode: 124 });
    expect(container.stop).toHaveBeenCalled();
    expect(container.remove).toHaveBeenCalledWith({ force: true });
  });

  it('returns the real exit code when the container exits before the timeout', async () => {
    const { docker } = fakeDocker({ waitNeverResolves: false });

    const pending = runJobContainer({ ...baseOptions, docker });
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(pending).resolves.toMatchObject({ timedOut: false, exitCode: 0 });
  });
});

describe('runJobContainer exit detection when container.wait() hangs', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('detects the real exit code by polling inspect() even if wait() never settles (docker-proxy 10m idle cutoff)', async () => {
    const { docker } = fakeDocker({
      waitNeverResolves: true,
      inspectStates: [{ Running: true }, { Running: true }, { Running: false, ExitCode: 3 }],
    });

    const pending = runJobContainer({ ...baseOptions, docker, timeoutSec: 3600, exitPollMs: 1000 });
    for (let i = 0; i < 10; i += 1) {
      await vi.advanceTimersByTimeAsync(1_000);
    }

    await expect(pending).resolves.toMatchObject({ timedOut: false, cancelled: false, exitCode: 3 });
  });
});

describe('runJobContainer shared Trivy database', () => {
  it('mounts it read-only next to the workspace and keeps every other restriction', async () => {
    const create = async (trivyDb?: { volumeName: string; subpath: string }) => {
      const { docker } = fakeDocker({ waitNeverResolves: false });
      await runJobContainer({
        ...baseOptions,
        docker,
        workspaceVolumeName: 'ws',
        workspaceSubpath: 'scan-1',
        ...(trivyDb ? { trivyDb } : {}),
      });
      const arg = vi.mocked(docker.createContainer).mock.calls[0]![0] as unknown as {
        _body: { HostConfig: Record<string, unknown> & { Mounts: unknown[] } };
      };
      return arg._body.HostConfig;
    };

    const { Mounts: without, ...restWithout } = await create();
    const { Mounts: withDb, ...restWith } = await create({ volumeName: 'tdb', subpath: 'db-1' });
    expect(without).toHaveLength(1);
    expect(withDb).toEqual([
      ...without,
      {
        Type: 'volume',
        Source: 'tdb',
        Target: '/trivy-db',
        ReadOnly: true,
        VolumeOptions: { Subpath: 'db-1' },
      },
    ]);
    expect(restWith).toEqual(restWithout);
  });
});

describe('runJobContainer createContainer secret isolation', () => {
  it('passes container options via _body with an empty _query so Env/Cmd are not serialized to query string', async () => {
    const { docker } = fakeDocker({ waitNeverResolves: false });
    const createContainerSpy = vi.mocked(docker.createContainer);

    await runJobContainer({
      ...baseOptions,
      docker,
      env: {
        SONAR_TOKEN: 'squ_super_secret_token_12345',
        apiToken: 'dd_secret_api_token_67890',
      },
      secretsToMask: ['squ_super_secret_token_12345', 'dd_secret_api_token_67890'],
    });

    expect(createContainerSpy).toHaveBeenCalledTimes(1);
    const arg = createContainerSpy.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    expect(arg).toBeDefined();
    expect(arg._query).toEqual({});
    expect(arg.Env).toBeUndefined();
    expect(arg.Cmd).toBeUndefined();

    const body = arg._body as {
      Image?: string;
      Cmd?: string[];
      Env?: string[];
      HostConfig?: {
        Privileged?: boolean;
        CapDrop?: string[];
        SecurityOpt?: string[];
        ReadonlyRootfs?: boolean;
      };
    };
    expect(body).toBeDefined();
    expect(body.Image).toBe(baseOptions.image);
    expect(body.Cmd).toEqual(['sh', '-c', 'set -e\nsleep 999']);
    expect(body.Env).toEqual(
      expect.arrayContaining([
        'SONAR_TOKEN=squ_super_secret_token_12345',
        'apiToken=dd_secret_api_token_67890',
      ]),
    );
    expect(body.HostConfig).toMatchObject({
      Privileged: false,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges:true'],
      ReadonlyRootfs: true,
    });
  });

  it('sends POST /containers/create through real docker-modem without Env, Cmd, or secrets in request path', async () => {
    const docker = new Docker({
      protocol: 'http',
      host: 'docker-proxy',
      port: 2375,
    });

    const capturedRequests: Array<{ method: string; path: string; body?: string }> = [];
    const fakeContainer = {
      attach: vi.fn(async () => new PassThrough()),
      start: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      kill: vi.fn(async () => undefined),
      remove: vi.fn(async () => undefined),
      wait: vi.fn(async () => ({ StatusCode: 0 })),
    };

    vi.spyOn(docker, 'getImage').mockReturnValue({
      inspect: vi.fn(async () => ({})),
    } as unknown as ReturnType<Docker['getImage']>);
    vi.spyOn(docker, 'getContainer').mockReturnValue(
      fakeContainer as unknown as ReturnType<Docker['getContainer']>,
    );
    vi.spyOn(docker.modem, 'demuxStream').mockImplementation(() => undefined);
    const modemWithBuildRequest = docker.modem as unknown as {
      buildRequest: (
        reqOpts: { method?: string; path?: string },
        context: unknown,
        data: unknown,
        callback: (err: Error | null, res?: unknown) => void,
      ) => void;
    };
    vi.spyOn(modemWithBuildRequest, 'buildRequest').mockImplementation(
      (reqOpts, _context, data, callback) => {
        capturedRequests.push({
          method: reqOpts.method ?? '',
          path: reqOpts.path ?? '',
          body: typeof data === 'string' ? data : undefined,
        });
        callback(null, { Id: 'container-test-id' });
      },
    );

    const secretToken = 'squ_real_modem_secret_98765';
    await runJobContainer({
      ...baseOptions,
      docker,
      env: {
        SONAR_TOKEN: secretToken,
      },
      secretsToMask: [secretToken],
    });

    const createReq = capturedRequests.find((r) => r.path.startsWith('/containers/create'));
    expect(createReq).toBeDefined();
    expect(createReq?.method).toBe('POST');
    expect(createReq?.path).not.toContain('Env=');
    expect(createReq?.path).not.toContain('Cmd=');
    expect(createReq?.path).not.toContain('SONAR_TOKEN');
    expect(createReq?.path).not.toContain(secretToken);
    expect(createReq?.path.replace(/\?$/, '')).toBe('/containers/create');

    const parsedBody = JSON.parse(createReq?.body ?? '{}') as {
      Env?: string[];
      HostConfig?: {
        Privileged?: boolean;
        CapDrop?: string[];
        SecurityOpt?: string[];
        ReadonlyRootfs?: boolean;
      };
    };
    expect(parsedBody.Env).toContain(`SONAR_TOKEN=${secretToken}`);
    expect(parsedBody.HostConfig).toMatchObject({
      Privileged: false,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges:true'],
      ReadonlyRootfs: true,
    });
  });
});

describe('buildShellScript — POSIX set -e with after_script', () => {
  it('keeps set -e active inside main commands without wrapping the subshell in ||', () => {
    const script = buildShellScript(['echo before'], ['false', 'echo should-not-run'], ['echo after']);

    // POSIX sh disables set -e inside any compound command on the left of ||
    expect(script).not.toMatch(/\)\s*\|\|/);
    expect(script).toContain('set +e');
    expect(script).toContain('set -e');
    expect(script).toContain('EXIT_CODE=$?');
    expect(script).toContain('echo after');
    expect(script).toContain('exit $EXIT_CODE');
  });
});

describe('runJobContainer cancellation via AbortSignal', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('stops and removes container immediately when abortSignal fires', async () => {
    const { docker, container } = fakeDocker({ waitNeverResolves: true });
    const controller = new AbortController();

    const pending = runJobContainer({
      ...baseOptions,
      docker,
      abortSignal: controller.signal,
    });

    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await vi.advanceTimersByTimeAsync(20_000);

    await expect(pending).resolves.toMatchObject({
      cancelled: true,
      timedOut: false,
    });
    expect(container.stop).toHaveBeenCalled();
    expect(container.remove).toHaveBeenCalledWith({ force: true });
  });

  it('returns cancelled immediately without creating container if abortSignal is already aborted', async () => {
    const { docker } = fakeDocker({ waitNeverResolves: false });
    const controller = new AbortController();
    controller.abort();

    const result = await runJobContainer({
      ...baseOptions,
      docker,
      abortSignal: controller.signal,
    });

    expect(result).toMatchObject({ cancelled: true, timedOut: false });
    expect(docker.createContainer).not.toHaveBeenCalled();
  });
});
