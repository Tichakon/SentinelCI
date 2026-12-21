import { PassThrough } from 'node:stream';
import Docker from 'dockerode';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runJobContainer } from './runner.js';

/**
 * Minimal fake of the dockerode surface used by runJobContainer.
 * `waitNeverResolves` simulates the observed production hang: the container
 * is killed on timeout, but `container.wait()` never settles, so the worker
 * never finalizes the job (it stays `running` forever).
 */
function fakeDocker(options: { waitNeverResolves: boolean }) {
  const container = {
    attach: vi.fn(async () => new PassThrough()),
    start: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    kill: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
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
