export type GitProviderType = 'github' | 'gitlab';

export interface DiscoveredGitRepo {
  id: string;
  name: string;
  fullName: string;
  namespace: string;
  cloneUrl: string;
  webUrl: string;
  defaultBranch: string;
  visibility: 'public' | 'private' | 'internal';
  description: string | null;
}

export interface FetchProviderReposOptions {
  provider: GitProviderType;
  baseUrl?: string | null;
  token: string;
  search?: string;
  page?: number;
  perPage?: number;
  fetchAll?: boolean;
  maxRepos?: number;
  fetchImpl?: typeof fetch;
}

export interface FetchProviderReposResult {
  repos: DiscoveredGitRepo[];
  page: number;
  perPage: number;
  hasMore: boolean;
  truncated: boolean;
}

const DEFAULT_MAX_REPOS = 2000;
const HARD_MAX_REPOS = 2000;

const DEFAULT_PROVIDER_BASE_URLS: Record<GitProviderType, string> = {
  github: 'https://api.github.com',
  gitlab: 'https://gitlab.com',
};

function isBlockedMetadataHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === '169.254.169.254' ||
    host.startsWith('169.254.') ||
    host === '0.0.0.0' ||
    host === 'metadata.google.internal' ||
    host.startsWith('fe80:')
  ) {
    return true;
  }
  return false;
}

export function validateProviderBaseUrl(
  provider: GitProviderType,
  rawBaseUrl?: string | null,
): string {
  const trimmed = (rawBaseUrl ?? '').trim();
  if (!trimmed) {
    return DEFAULT_PROVIDER_BASE_URLS[provider];
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Base URL ไม่ถูกต้อง กรุณาระบุ URL ที่ขึ้นต้นด้วย https:// หรือ http://');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Base URL ต้องใช้โปรโตคอล http:// หรือ https:// เท่านั้น');
  }

  if (parsed.username || parsed.password) {
    throw new Error('ห้ามใส่ username หรือ password ใน Base URL');
  }

  if (isBlockedMetadataHost(parsed.hostname)) {
    throw new Error('ไม่อนุญาตให้เชื่อมต่อกับ host ดังกล่าวด้วยเหตุผลด้านความปลอดภัย');
  }

  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
}

interface GitHubRepoRaw {
  id: number | string;
  name?: string;
  full_name?: string;
  owner?: { login?: string };
  clone_url?: string;
  html_url?: string;
  default_branch?: string;
  private?: boolean;
  description?: string | null;
}

export function mapGitHubRepo(raw: GitHubRepoRaw): DiscoveredGitRepo | null {
  if (!raw.clone_url || !raw.name) return null;
  const fullName = raw.full_name || raw.name;
  const namespace =
    raw.owner?.login || (fullName.includes('/') ? fullName.split('/')[0] : '');
  return {
    id: String(raw.id),
    name: raw.name,
    fullName,
    namespace,
    cloneUrl: raw.clone_url,
    webUrl: raw.html_url || raw.clone_url,
    defaultBranch: raw.default_branch || 'main',
    visibility: raw.private ? 'private' : 'public',
    description: raw.description ?? null,
  };
}

interface GitLabRepoRaw {
  id: number | string;
  name?: string;
  path_with_namespace?: string;
  namespace?: { full_path?: string; path?: string };
  http_url_to_repo?: string;
  web_url?: string;
  default_branch?: string;
  visibility?: string;
  description?: string | null;
}

export function mapGitLabRepo(raw: GitLabRepoRaw): DiscoveredGitRepo | null {
  if (!raw.http_url_to_repo || !raw.name) return null;
  const fullName = raw.path_with_namespace || raw.name;
  const fallbackNamespace = fullName.includes('/')
    ? fullName.split('/').slice(0, -1).join('/')
    : '';
  const namespace = raw.namespace?.full_path || raw.namespace?.path || fallbackNamespace;
  const visibility: DiscoveredGitRepo['visibility'] =
    raw.visibility === 'public'
      ? 'public'
      : raw.visibility === 'internal'
        ? 'internal'
        : 'private';

  return {
    id: String(raw.id),
    name: raw.name,
    fullName,
    namespace,
    cloneUrl: raw.http_url_to_repo,
    webUrl: raw.web_url || raw.http_url_to_repo,
    defaultBranch: raw.default_branch || 'main',
    visibility,
    description: raw.description ?? null,
  };
}

export async function fetchProviderRepos(
  options: FetchProviderReposOptions,
): Promise<FetchProviderReposResult> {
  const baseUrl = validateProviderBaseUrl(options.provider, options.baseUrl);
  const fetchAll = Boolean(options.fetchAll);
  const search = (options.search ?? '').trim();
  // For GitHub, searching only a single page misses repos on later pages; scan across pages when fetchAll or search is used.
  const scanAllPages = fetchAll || (options.provider === 'github' && search.length > 0);
  const startPage = scanAllPages ? 1 : Math.max(1, options.page ?? 1);
  const perPage = scanAllPages
    ? 100
    : Math.min(100, Math.max(1, options.perPage ?? 50));
  const maxRepos = Math.min(
    HARD_MAX_REPOS,
    Math.max(1, options.maxRepos ?? DEFAULT_MAX_REPOS),
  );
  const fetchFn = options.fetchImpl ?? fetch;

  const controller = new AbortController();
  const timeoutMs = scanAllPages ? 45_000 : 15_000;
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  const filterBySearch = (list: DiscoveredGitRepo[]): DiscoveredGitRepo[] => {
    if (!search) return list;
    const q = search.toLowerCase();
    return list.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.fullName.toLowerCase().includes(q) ||
        r.namespace.toLowerCase().includes(q) ||
        (r.description ? r.description.toLowerCase().includes(q) : false),
    );
  };

  try {
    if (options.provider === 'github') {
      const apiBase =
        baseUrl === 'https://github.com'
          ? 'https://api.github.com'
          : baseUrl.endsWith('/api/v3') || baseUrl === 'https://api.github.com'
            ? baseUrl
            : `${baseUrl}/api/v3`;

      const fetchGitHubPage = async (pageNum: number) => {
        const url = new URL(`${apiBase}/user/repos`);
        url.searchParams.set('affiliation', 'owner,collaborator,organization_member');
        url.searchParams.set('sort', 'updated');
        url.searchParams.set('per_page', String(perPage));
        url.searchParams.set('page', String(pageNum));

        const res = await fetchFn(url.toString(), {
          headers: {
            Authorization: `Bearer ${options.token}`,
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'SentinelCI',
          },
          signal: controller.signal,
        });

        if (res.status === 401 || res.status === 403) {
          throw new Error('Token ไม่มีสิทธิ์หรือหมดอายุ (GitHub ตอบกลับ 401/403) กรุณาตรวจสอบสิทธิ์ repo ของ PAT');
        }
        if (!res.ok) {
          throw new Error(`ไม่สามารถดึงรายการ Repo จาก GitHub ได้ (HTTP ${res.status})`);
        }

        const rawList = (await res.json()) as GitHubRepoRaw[];
        if (!Array.isArray(rawList)) {
          throw new Error('รูปแบบข้อมูลจาก GitHub API ไม่ถูกต้อง');
        }

        const mapped = rawList
          .map(mapGitHubRepo)
          .filter((r): r is DiscoveredGitRepo => r !== null);

        const linkHeader = res.headers.get('link') ?? '';
        const hasNext = linkHeader.includes('rel="next"') || rawList.length === perPage;
        return { mapped, hasNext };
      };

      if (!scanAllPages) {
        const { mapped, hasNext } = await fetchGitHubPage(startPage);
        return {
          repos: filterBySearch(mapped),
          page: startPage,
          perPage,
          hasMore: hasNext,
          truncated: false,
        };
      }

      const collected: DiscoveredGitRepo[] = [];
      let currentPage = startPage;
      let truncated = false;
      const maxPages = Math.ceil(maxRepos / perPage) + 2;

      while (currentPage <= maxPages) {
        const { mapped, hasNext } = await fetchGitHubPage(currentPage);
        const filtered = filterBySearch(mapped);
        collected.push(...filtered);

        if (collected.length >= maxRepos) {
          if (collected.length > maxRepos) {
            collected.length = maxRepos;
            truncated = true;
          } else if (hasNext) {
            truncated = true;
          }
          break;
        }
        if (!hasNext || mapped.length === 0) {
          break;
        }
        currentPage += 1;
      }

      return {
        repos: collected,
        page: currentPage,
        perPage,
        hasMore: truncated,
        truncated,
      };
    }

    // GitLab (gitlab.com or self-hosted)
    const apiBase = baseUrl.endsWith('/api/v4') ? baseUrl : `${baseUrl}/api/v4`;

    const fetchGitLabPage = async (pageNum: number) => {
      const url = new URL(`${apiBase}/projects`);
      url.searchParams.set('membership', 'true');
      url.searchParams.set('simple', 'true');
      url.searchParams.set('order_by', 'last_activity_at');
      url.searchParams.set('per_page', String(perPage));
      url.searchParams.set('page', String(pageNum));
      if (search) {
        url.searchParams.set('search', search);
      }

      const res = await fetchFn(url.toString(), {
        headers: {
          'PRIVATE-TOKEN': options.token,
          'User-Agent': 'SentinelCI',
        },
        signal: controller.signal,
      });

      if (res.status === 401 || res.status === 403) {
        throw new Error('Token ไม่มีสิทธิ์หรือหมดอายุ (GitLab ตอบกลับ 401/403) กรุณาตรวจสอบสิทธิ์ read_api/read_repository ของ PAT');
      }
      if (!res.ok) {
        throw new Error(`ไม่สามารถดึงรายการ Repo จาก GitLab ได้ (HTTP ${res.status})`);
      }

      const rawList = (await res.json()) as GitLabRepoRaw[];
      if (!Array.isArray(rawList)) {
        throw new Error('รูปแบบข้อมูลจาก GitLab API ไม่ถูกต้อง');
      }

      const mapped = rawList
        .map(mapGitLabRepo)
        .filter((r): r is DiscoveredGitRepo => r !== null);

      const nextPageHeader = res.headers.get('x-next-page') ?? '';
      const hasNext = nextPageHeader.trim().length > 0 || rawList.length === perPage;
      return { mapped, hasNext };
    };

    if (!scanAllPages) {
      const { mapped, hasNext } = await fetchGitLabPage(startPage);
      return {
        repos: mapped,
        page: startPage,
        perPage,
        hasMore: hasNext,
        truncated: false,
      };
    }

    const collected: DiscoveredGitRepo[] = [];
    let currentPage = startPage;
    let truncated = false;
    const maxPages = Math.ceil(maxRepos / perPage) + 2;

    while (currentPage <= maxPages) {
      const { mapped, hasNext } = await fetchGitLabPage(currentPage);
      collected.push(...mapped);

      if (collected.length >= maxRepos) {
        if (collected.length > maxRepos) {
          collected.length = maxRepos;
          truncated = true;
        } else if (hasNext) {
          truncated = true;
        }
        break;
      }
      if (!hasNext || mapped.length === 0) {
        break;
      }
      currentPage += 1;
    }

    return {
      repos: collected,
      page: currentPage,
      perPage,
      hasMore: truncated,
      truncated,
    };
  } finally {
    clearTimeout(timeout);
  }
}
