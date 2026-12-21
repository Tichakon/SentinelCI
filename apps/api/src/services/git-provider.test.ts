import { describe, expect, it, vi } from 'vitest';
import {
  fetchProviderRepos,
  mapGitHubRepo,
  mapGitLabRepo,
  validateProviderBaseUrl,
} from './git-provider.js';

describe('validateProviderBaseUrl', () => {
  it('returns default API URLs when baseUrl is omitted', () => {
    expect(validateProviderBaseUrl('github')).toBe('https://api.github.com');
    expect(validateProviderBaseUrl('gitlab')).toBe('https://gitlab.com');
  });

  it('normalizes trailing slashes for valid self-hosted URLs', () => {
    expect(validateProviderBaseUrl('gitlab', 'https://git.company.internal///')).toBe(
      'https://git.company.internal',
    );
  });

  it('rejects non-http(s) schemes and metadata SSRF hosts', () => {
    expect(() => validateProviderBaseUrl('gitlab', 'file:///etc/passwd')).toThrow();
    expect(() => validateProviderBaseUrl('gitlab', 'http://169.254.169.254/latest')).toThrow();
    expect(() => validateProviderBaseUrl('github', 'https://user:pass@github.com')).toThrow();
  });

  it.each([
    'http://localhost:8080',
    'http://sub.localhost/api',
    'http://127.0.0.1:4000',
    'http://127.0.1.1/api',
    'http://0.0.0.0:8080',
    'http://[::1]:8080',
    'http://[0:0:0:0:0:0:0:1]/',
    'http://[::]/',
    'http://[::ffff:127.0.0.1]:4000',
    'http://[::ffff:7f00:1]:4000',
    'http://[::ffff:169.254.169.254]/latest',
    'http://[::ffff:a9fe:a9fe]/latest',
    'http://[fe80::1]/',
    'http://docker-proxy:2375',
    'http://postgres:5432',
    'http://redis:6379',
    'http://metadata.google.internal/computeMetadata/v1/',
  ])('blocks loopback, IPv4-mapped IPv6, and internal infra SSRF URL: %s', (badUrl) => {
    expect(() => validateProviderBaseUrl('gitlab', badUrl)).toThrow();
  });
});

describe('repo mappers', () => {
  it('maps GitHub repository payload', () => {
    const mapped = mapGitHubRepo({
      id: 123,
      name: 'web-app',
      full_name: 'acme-org/web-app',
      owner: { login: 'acme-org' },
      clone_url: 'https://github.com/acme-org/web-app.git',
      html_url: 'https://github.com/acme-org/web-app',
      default_branch: 'main',
      private: true,
      description: 'Frontend app',
    });

    expect(mapped).toEqual({
      id: '123',
      name: 'web-app',
      fullName: 'acme-org/web-app',
      namespace: 'acme-org',
      cloneUrl: 'https://github.com/acme-org/web-app.git',
      webUrl: 'https://github.com/acme-org/web-app',
      defaultBranch: 'main',
      visibility: 'private',
      description: 'Frontend app',
    });
  });

  it('maps GitLab repository payload including nested subgroup namespace', () => {
    const mapped = mapGitLabRepo({
      id: 456,
      name: 'billing-api',
      path_with_namespace: 'acme/payments/billing-api',
      namespace: { full_path: 'acme/payments' },
      http_url_to_repo: 'https://gitlab.company.com/acme/payments/billing-api.git',
      web_url: 'https://gitlab.company.com/acme/payments/billing-api',
      default_branch: 'develop',
      visibility: 'internal',
      description: null,
    });

    expect(mapped).toEqual({
      id: '456',
      name: 'billing-api',
      fullName: 'acme/payments/billing-api',
      namespace: 'acme/payments',
      cloneUrl: 'https://gitlab.company.com/acme/payments/billing-api.git',
      webUrl: 'https://gitlab.company.com/acme/payments/billing-api',
      defaultBranch: 'develop',
      visibility: 'internal',
      description: null,
    });
  });
});

describe('fetchProviderRepos', () => {
  it('fetches and filters GitHub repos using Bearer token', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ link: '' }),
      json: async () => [
        {
          id: 1,
          name: 'api-service',
          full_name: 'team-a/api-service',
          owner: { login: 'team-a' },
          clone_url: 'https://github.com/team-a/api-service.git',
          html_url: 'https://github.com/team-a/api-service',
          default_branch: 'main',
          private: true,
        },
        {
          id: 2,
          name: 'docs',
          full_name: 'team-a/docs',
          owner: { login: 'team-a' },
          clone_url: 'https://github.com/team-a/docs.git',
          html_url: 'https://github.com/team-a/docs',
          default_branch: 'main',
          private: false,
        },
      ],
    });

    const result = await fetchProviderRepos({
      provider: 'github',
      token: 'ghp_test_token',
      search: 'api',
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(result.repos).toHaveLength(1);
    expect(result.repos[0]?.name).toBe('api-service');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('fetches GitLab repos using PRIVATE-TOKEN header', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'x-next-page': '2' }),
      json: async () => [
        {
          id: 9,
          name: 'mobile',
          path_with_namespace: 'org/mobile',
          namespace: { full_path: 'org' },
          http_url_to_repo: 'https://gitlab.com/org/mobile.git',
          web_url: 'https://gitlab.com/org/mobile',
          default_branch: 'main',
          visibility: 'private',
        },
      ],
    });

    const result = await fetchProviderRepos({
      provider: 'gitlab',
      token: 'glpat_test',
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(result.repos).toHaveLength(1);
    expect(result.hasMore).toBe(true);
    expect(result.repos[0]?.namespace).toBe('org');
  });

  it('fetches all GitHub pages when fetchAll is true and searches across pages', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({
          link: '<https://api.github.com/user/repos?page=2>; rel="next"',
        }),
        json: async () => [
          {
            id: 1,
            name: 'alpha',
            full_name: 'org/alpha',
            owner: { login: 'org' },
            clone_url: 'https://github.com/org/alpha.git',
            html_url: 'https://github.com/org/alpha',
            default_branch: 'main',
            private: true,
          },
        ],
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ link: '' }),
        json: async () => [
          {
            id: 2,
            name: 'billing-core',
            full_name: 'org/billing-core',
            owner: { login: 'org' },
            clone_url: 'https://github.com/org/billing-core.git',
            html_url: 'https://github.com/org/billing-core',
            default_branch: 'main',
            private: true,
          },
        ],
      });

    const result = await fetchProviderRepos({
      provider: 'github',
      token: 'ghp_test_token',
      search: 'billing',
      fetchAll: true,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result.repos).toHaveLength(1);
    expect(result.repos[0]?.name).toBe('billing-core');
    expect(result.hasMore).toBe(false);
    expect(result.truncated).toBe(false);
  });

  it('caps fetched repos at maxRepos and marks truncated=true when more pages remain', async () => {
    const makePage = (startId: number, hasNext: boolean) => ({
      ok: true,
      status: 200,
      headers: new Headers({
        link: hasNext ? `<https://api.github.com/user/repos?page=${startId + 1}>; rel="next"` : '',
      }),
      json: async () => [
        {
          id: startId,
          name: `repo-${startId}`,
          full_name: `org/repo-${startId}`,
          owner: { login: 'org' },
          clone_url: `https://github.com/org/repo-${startId}.git`,
          html_url: `https://github.com/org/repo-${startId}`,
          default_branch: 'main',
          private: true,
        },
        {
          id: startId + 1,
          name: `repo-${startId + 1}`,
          full_name: `org/repo-${startId + 1}`,
          owner: { login: 'org' },
          clone_url: `https://github.com/org/repo-${startId + 1}.git`,
          html_url: `https://github.com/org/repo-${startId + 1}`,
          default_branch: 'main',
          private: true,
        },
      ],
    });

    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(makePage(1, true))
      .mockResolvedValueOnce(makePage(3, true));

    const result = await fetchProviderRepos({
      provider: 'github',
      token: 'ghp_test_token',
      fetchAll: true,
      maxRepos: 3,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result.repos).toHaveLength(3);
    expect(result.truncated).toBe(true);
    expect(result.hasMore).toBe(true);
  });

  it('fetches all GitLab pages when fetchAll is true', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ 'x-next-page': '2' }),
        json: async () => [
          {
            id: 10,
            name: 'svc-a',
            path_with_namespace: 'org/svc-a',
            namespace: { full_path: 'org' },
            http_url_to_repo: 'https://gitlab.com/org/svc-a.git',
            web_url: 'https://gitlab.com/org/svc-a',
            default_branch: 'main',
            visibility: 'private',
          },
        ],
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ 'x-next-page': '' }),
        json: async () => [
          {
            id: 11,
            name: 'svc-b',
            path_with_namespace: 'org/svc-b',
            namespace: { full_path: 'org' },
            http_url_to_repo: 'https://gitlab.com/org/svc-b.git',
            web_url: 'https://gitlab.com/org/svc-b',
            default_branch: 'main',
            visibility: 'private',
          },
        ],
      });

    const result = await fetchProviderRepos({
      provider: 'gitlab',
      token: 'glpat_test',
      fetchAll: true,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result.repos.map((r) => r.name)).toEqual(['svc-a', 'svc-b']);
    expect(result.hasMore).toBe(false);
    expect(result.truncated).toBe(false);
  });

  it('disables HTTP redirects and rejects 3xx responses on GitHub', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 302,
      headers: new Headers({ location: 'http://169.254.169.254/latest' }),
      json: async () => [],
    });

    await expect(
      fetchProviderRepos({
        provider: 'github',
        baseUrl: 'https://git.company.internal',
        token: 'ghp_secret',
        fetchImpl: mockFetch as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/redirect/i);

    expect(mockFetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ redirect: 'manual' }),
    );
  });

  it('disables HTTP redirects and rejects 3xx responses on GitLab', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 301,
      headers: new Headers({ location: 'http://127.0.0.1:4000/api/health' }),
      json: async () => [],
    });

    await expect(
      fetchProviderRepos({
        provider: 'gitlab',
        baseUrl: 'https://gitlab.company.internal',
        token: 'glpat_secret',
        fetchImpl: mockFetch as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/redirect/i);

    expect(mockFetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ redirect: 'manual' }),
    );
  });

  it('blocks requests when hostname resolves to a loopback or metadata IP', async () => {
    const mockFetch = vi.fn();
    const mockLookup = vi.fn().mockResolvedValue([
      { address: '127.0.0.1', family: 4 },
    ]);

    await expect(
      fetchProviderRepos({
        provider: 'gitlab',
        baseUrl: 'https://evil-rebind.example.com',
        token: 'glpat_secret',
        fetchImpl: mockFetch as unknown as typeof fetch,
        lookupImpl: mockLookup,
      }),
    ).rejects.toThrow();

    expect(mockFetch).not.toHaveBeenCalled();
  });
});
