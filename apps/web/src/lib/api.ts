import { expiredSessionUrl, formatRetryAfter } from './session';

export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/+$/, '') || 'http://localhost:4000';

const TOKEN_STORAGE_KEY = 'scanner_jwt_token';

export type UserRole = 'admin' | 'member';
export type CredentialType = 'git_pat' | 'git_ssh' | 'scanner_secret';

export interface AuthUser {
  id: string;
  email: string;
  role: UserRole;
  createdAt: string;
}

export interface ManagedUserRecord extends AuthUser {
  projectCount: number;
  soleOwnerCount: number;
}

export interface CredentialUsageItem {
  kind: 'template_source' | 'defectdojo' | 'project' | 'share';
  id: string;
  label: string;
}

export interface ProjectScannerSecret {
  id: string;
  name: string;
  /** Names of the variables it sets, never their values. Empty when it cannot be decrypted. */
  keys: string[];
  shared: boolean;
  selected: boolean;
}

export interface SecretShareMember {
  id: string;
  email: string;
  shared: boolean;
}

export interface CredentialRecord {
  id: string;
  name: string;
  type: CredentialType;
  description?: string | null;
  expiresAt?: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt?: string;
  usage?: {
    count: number;
    items: CredentialUsageItem[];
  };
}

export interface TemplateSourceRecord {
  id: string;
  name: string;
  gitUrl: string;
  branch: string;
  credentialId: string | null;
  lastCommitSha: string | null;
  lastSyncedAt: string | null;
  createdAt: string;
}

export interface TemplateRecord {
  id: string;
  sourceId: string | null;
  folderPath: string;
  name: string;
  yamlContent: string;
  commitSha: string | null;
  updatedAt: string;
}

export interface ScanSummaryCounts {
  critical?: number;
  high?: number;
  medium?: number;
  low?: number;
  info?: number;
  total?: number;
}

export interface ScanEolItem {
  ecosystem: 'nodejs' | 'python' | 'go' | 'php' | 'java' | 'ruby' | 'dotnet' | 'docker';
  product: string;
  displayName: string;
  detectedVersion: string;
  cycle: string | null;
  status: 'eol' | 'eos-soon' | 'supported' | 'unknown';
  eolDate: string | null;
  eosDate: string | null;
  daysUntilEol: number | null;
  sourcePath: string;
}

export interface ScanEolReport {
  snapshotDate: string;
  checkedAt: string;
  eosWarningDays: number;
  counts: {
    eol: number;
    eosSoon: number;
    supported: number;
    unknown: number;
    total: number;
  };
  items: ScanEolItem[];
}

export interface ScanReadinessCheck {
  id: string;
  severity: 'important' | 'recommended';
  status: 'pass' | 'fail' | 'na';
  paths: string[];
  pathCount: number;
}

export interface ScanReadinessReport {
  checkedAt: string;
  stacks: string[];
  counts: { important: number; recommended: number; pass: number; na: number };
  checks: ScanReadinessCheck[];
}

export interface ScanRecord {
  id: string;
  projectId?: string | null;
  repoUrl: string;
  branch: string;
  commitSha: string | null;
  templateId: string | null;
  credentialId?: string | null;
  ignorePaths?: string[] | null;
  yamlOverride?: string | null;
  mergedYaml: string | null;
  status: string;
  summaryCountsJson: ScanSummaryCounts | null;
  eolReportJson?: ScanEolReport | null;
  readinessReportJson?: ScanReadinessReport | null;
  defectdojoEngagementUrl: string | null;
  sonarqubeUrl: string | null;
  trigger?: 'manual' | 'schedule';
  errorMessage: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface ScanJobRecord {
  id: string;
  scanId: string;
  stage: string;
  jobName: string;
  jobOrder?: number;
  image: string;
  status: string;
  exitCode: number | null;
  logPath: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface ScanFindingRecord {
  id: string;
  scanId: string;
  tool: string;
  severity: string;
  title: string;
  filePath: string | null;
  line: number | null;
  ruleId: string | null;
  description: string | null;
}

export interface ProjectLatestScan {
  id: string;
  projectId: string | null;
  branch: string;
  status: string;
  summaryCountsJson: ScanSummaryCounts | null;
  createdAt: string;
}

export type ProjectGroupColor =
  | 'cyan'
  | 'emerald'
  | 'violet'
  | 'amber'
  | 'rose'
  | 'sky'
  | 'slate';

export interface ProjectGroupRecord {
  id: string;
  name: string;
  description: string | null;
  color: ProjectGroupColor | string | null;
  projectCount?: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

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
  alreadyImported: boolean;
}

export type ProjectRole = 'owner' | 'editor' | 'viewer';

export interface ProjectMember {
  userId: string;
  email: string;
  role: ProjectRole;
  createdAt: string;
}

export interface ProjectRecord {
  /** What the signed-in user may do; admins are 'owner' everywhere. */
  role: ProjectRole;
  /** False for an admin who was not added to the project. */
  isMember: boolean;
  id: string;
  name: string;
  repoUrl: string;
  defaultBranch: string;
  defaultTemplateId: string | null;
  defaultCredentialId: string | null;
  groupId: string | null;
  ignorePaths?: string[] | null;
  groupName?: string | null;
  groupColor?: string | null;
  defaultTemplateName?: string | null;
  defaultCredentialName?: string | null;
  scanCount?: number;
  latestScan?: ProjectLatestScan | null;
  latestCompletedScan?: ProjectLatestScan | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ResourceLimitsConfig {
  cpuLimit?: number;
  memoryMb?: number;
  timeoutSeconds?: number;
  maxConcurrentScans?: number;
}

export interface DefectDojoConfig {
  url?: string;
  productName?: string;
  credentialId?: string;
  enabled?: boolean;
}

export interface SystemPolicyRecord {
  id?: string;
  key: string;
  imageAllowlist: string[];
  egressAllowlist: string[];
  resourceLimits: ResourceLimitsConfig;
  defectdojoConfig: DefectDojoConfig;
  defaultTimezone: string;
  updatedAt?: string;
}

export interface PolicyResponse {
  policy: SystemPolicyRecord;
  /** Null when the server does not say how many scans the machine may run at once. */
  limits: { workerConcurrency: number | null };
}

export interface ScanComparison {
  baseline: { id: string; createdAt: string; commitSha: string | null };
  counts: { new: number; existing: number; fixed: number; uncompared: number };
  statuses: Record<string, 'new' | 'existing' | 'uncompared'>;
  fixed: ScanFindingRecord[];
  missingTools: Array<{ tool: string }>;
  olderTools: Array<{ tool: string; scanId: string }>;
  warnings: Array<'pipeline_changed' | 'ignore_paths_changed'>;
}

export type SchedulePausedReason =
  | 'user_missing'
  | 'no_access'
  | 'repo_changed'
  | 'credential_unusable'
  | 'template_missing';

export interface ScheduleInput {
  branch: string;
  templateId: string | null;
  credentialId: string | null;
  frequency: 'daily' | 'weekly';
  /** 0 = Sunday */
  weekday: number | null;
  timeOfDay: string;
  timezone: string;
}

export interface ScanSchedule extends ScheduleInput {
  id: string;
  templateName: string | null;
  usesTemplate: boolean;
  usesCredential: boolean;
  enabled: boolean;
  pausedReason: SchedulePausedReason | null;
  nextRunAt: string | null;
  responsibleEmail: string | null;
  lastScan: { id: string; status: string; createdAt: string } | null;
}

export interface SchedulesResponse {
  schedules: ScanSchedule[];
  defaultTimezone: string;
}

export type NotificationChannelType = 'webhook' | 'teams' | 'email';
export type NotificationEventName = 'scan_failed' | 'new_critical_high' | 'scan_completed';

export interface NotificationChannel {
  id: string;
  type: NotificationChannelType;
  name: string;
  urlHost: string | null;
  recipientCount: number;
  /** Null unless the reader may manage the channels. */
  recipients: string[] | null;
  events: NotificationEventName[];
  enabled: boolean;
  lastDelivery: {
    status: 'pending' | 'sent' | 'failed';
    error: string | null;
    at: string;
    test: boolean;
  } | null;
}

export interface NotificationChannelsResponse {
  emailAvailable: boolean;
  channels: NotificationChannel[];
}

export interface NotificationChannelInput {
  name: string;
  events: NotificationEventName[];
  enabled: boolean;
  url?: string;
  recipients?: string[];
}

export interface TemplateValidationJob {
  name: string;
  stage: string;
  image?: string;
}

export interface TemplateValidationResponse {
  valid: boolean;
  error?: string;
  pipeline?: {
    stages: string[];
    jobCount: number;
    jobs: TemplateValidationJob[];
    warnings: string[];
  };
  policy?: {
    allowed: boolean;
    violations: string[];
  };
}

export class ApiError extends Error {
  status: number;
  details?: unknown;

  constructor(message: string, status: number, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

export function getAuthToken(): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return window.localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setAuthToken(token: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
}

export function clearAuthToken(): void {
  if (typeof window === 'undefined') {
    return;
  }
  window.localStorage.removeItem(TOKEN_STORAGE_KEY);
}

/**
 * A 401 for a token we sent means the session ended (expired, password changed or account
 * deleted). Sends the user to the sign-in page, which returns them here afterwards.
 */
function endSessionIfRejected(status: number, sentToken: string | null): void {
  if (status !== 401 || !sentToken || typeof window === 'undefined') {
    return;
  }
  // Another tab may have signed in again meanwhile: keep that newer session
  if (getAuthToken() !== sentToken) {
    return;
  }
  clearAuthToken();
  window.location.assign(expiredSessionUrl(window.location.pathname, window.location.search));
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  // Signing in needs no session, and its 401 means a wrong password
  const token = path === '/api/auth/login' ? null : getAuthToken();
  const headers = new Headers(init.headers);

  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers,
  });

  if (response.status === 204) {
    return undefined as T;
  }

  let data: unknown = null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    data = await response.json().catch(() => null);
  } else {
    const text = await response.text().catch(() => '');
    data = text ? { error: text } : null;
  }

  if (!response.ok) {
    endSessionIfRejected(response.status, token);
    const errorObj = (data && typeof data === 'object' ? data : {}) as {
      error?: string;
      message?: string;
      details?: unknown;
      retryAfterSeconds?: number;
    };
    if (response.status === 429 && typeof errorObj.retryAfterSeconds === 'number') {
      throw new ApiError(formatRetryAfter(errorObj.retryAfterSeconds), 429);
    }
    const message =
      errorObj.error || errorObj.message || `Request failed with status ${response.status}`;
    throw new ApiError(message, response.status, errorObj.details ?? data);
  }

  return data as T;
}

export interface ScanArtifactRecord {
  path: string;
  name: string;
  sizeBytes: number;
  contentType: string;
  previewable: boolean;
}

/**
 * Fetches a scan artifact as a Blob using the Bearer token. Plain links and iframes
 * cannot send the Authorization header, so callers wrap the result in an object URL.
 */
export async function fetchScanArtifactBlob(
  scanId: string,
  relativePath: string,
  mode: 'download' | 'preview',
): Promise<Blob> {
  const token = getAuthToken();
  const url = new URL(
    `${API_BASE_URL}/api/scans/${encodeURIComponent(scanId)}/artifacts/file`,
  );
  url.searchParams.set('path', relativePath);
  url.searchParams.set('mode', mode);

  const headers = new Headers();
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const response = await fetch(url.toString(), { headers });
  if (!response.ok) {
    endSessionIfRejected(response.status, token);
    const text = await response.text().catch(() => '');
    let message = `Request failed with status ${response.status}`;
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed.error) {
        message = parsed.error;
      }
    } catch {
      // Non-JSON error body: keep the generic message
    }
    throw new ApiError(message, response.status);
  }
  return response.blob();
}

export async function fetchEngagementReportBlob(
  scanId: string,
  format: 'html' | 'pdf' | 'csv',
  activeOnly = true,
): Promise<{ blob: Blob; filename: string }> {
  const token = getAuthToken();
  const url = new URL(
    `${API_BASE_URL}/api/scans/${encodeURIComponent(scanId)}/engagement-report`,
  );
  url.searchParams.set('format', format);
  url.searchParams.set('activeOnly', activeOnly ? 'true' : 'false');

  const headers = new Headers();
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const response = await fetch(url.toString(), { headers });
  if (!response.ok) {
    endSessionIfRejected(response.status, token);
    const text = await response.text().catch(() => '');
    let message = `Request failed with status ${response.status}`;
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed.error) {
        message = parsed.error;
      }
    } catch {
      // Non-JSON error body: keep the generic message
    }
    throw new ApiError(message, response.status);
  }

  const disposition = response.headers.get('Content-Disposition') ?? '';
  const match = disposition.match(/filename="([^"]+)"/i);
  const filename = match?.[1] ?? `engagement-report-${scanId}.${format}`;
  const blob = await response.blob();
  return { blob, filename };
}

export interface ScanLogStreamHandlers {
  onConnected: (data: string) => void;
  onMessage: (data: string) => void;
  onStatusChange: (status: 'connecting' | 'connected' | 'disconnected') => void;
}

const SSE_RECONNECT_DELAY_MS = 3000;

/**
 * Subscribe to the scan live log SSE stream.
 *
 * Uses `fetch` (not `EventSource`) so the JWT is sent in the `Authorization`
 * header instead of the URL query string, which would otherwise leak the token
 * into API access logs. Reconnects automatically until the returned cleanup
 * function is called.
 */
export function subscribeScanLogStream(
  scanId: string,
  handlers: ScanLogStreamHandlers,
): () => void {
  let stopped = false;
  let controller: AbortController | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const connect = async (): Promise<void> => {
    if (stopped) return;
    handlers.onStatusChange('connecting');
    controller = new AbortController();
    const headers = new Headers({ Accept: 'text/event-stream' });
    const token = getAuthToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }

    try {
      const response = await fetch(
        `${API_BASE_URL}/api/scans/${encodeURIComponent(scanId)}/logs/stream`,
        { headers, signal: controller.signal, cache: 'no-store' },
      );
      if (!response.ok || !response.body) {
        endSessionIfRejected(response.status, token);
        if (response.status >= 400 && response.status < 500) {
          // Non-retryable client error (e.g. 401 Unauthorized, 403 Forbidden, 404 Not Found)
          stopped = true;
          handlers.onStatusChange('disconnected');
          return;
        }
        throw new Error(`SSE request failed with status ${response.status}`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (!stopped) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let boundary = buffer.indexOf('\n\n');
        while (boundary !== -1) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          dispatchSseBlock(block, handlers);
          boundary = buffer.indexOf('\n\n');
        }
      }
    } catch {
      // Aborted on cleanup or a network/HTTP error; reconnect below if still active.
    }

    if (stopped) return;
    handlers.onStatusChange('disconnected');
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, SSE_RECONNECT_DELAY_MS);
  };

  void connect();

  return () => {
    stopped = true;
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    controller?.abort();
    handlers.onStatusChange('disconnected');
  };
}

function dispatchSseBlock(block: string, handlers: ScanLogStreamHandlers): void {
  let eventName = 'message';
  const dataLines: string[] = [];

  for (const rawLine of block.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '' || line.startsWith(':')) continue; // comments / heartbeat
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (field === 'event') eventName = value;
    if (field === 'data') dataLines.push(value);
  }

  if (dataLines.length === 0) return;
  const data = dataLines.join('\n');
  handlers.onStatusChange('connected');
  if (eventName === 'connected') {
    handlers.onConnected(data);
  } else {
    handlers.onMessage(data);
  }
}

export const api = {
  // Auth
  login(email: string, password: string) {
    return apiFetch<{ token: string; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  },
  register(email: string, password: string) {
    return apiFetch<{ token: string; user: AuthUser }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  },
  me() {
    return apiFetch<{ user: AuthUser }>('/api/auth/me');
  },
  getRegistrationStatus() {
    return apiFetch<{ registrationOpen: boolean }>('/api/auth/registration');
  },
  changePassword(currentPassword: string, newPassword: string) {
    return apiFetch<{ token: string }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  },

  // Users (admin)
  listUsers() {
    return apiFetch<{ users: ManagedUserRecord[] }>('/api/users');
  },
  createUser(email: string, password: string) {
    return apiFetch<{ user: AuthUser }>('/api/users', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  },
  resetUserPassword(id: string, password: string) {
    return apiFetch<void>(`/api/users/${encodeURIComponent(id)}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
  },
  deleteUser(id: string) {
    return apiFetch<void>(`/api/users/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  // Scans
  listScans() {
    return apiFetch<{ scans: ScanRecord[] }>('/api/scans');
  },
  getScanComparison(id: string) {
    return apiFetch<{ comparison: ScanComparison | null }>(
      `/api/scans/${encodeURIComponent(id)}/comparison`,
    );
  },
  getScan(id: string) {
    return apiFetch<{
      scan: ScanRecord;
      jobs: ScanJobRecord[];
      findings: ScanFindingRecord[];
      viewer: { role: ProjectRole; startedByViewer: boolean };
    }>(`/api/scans/${encodeURIComponent(id)}`);
  },
  getScanJobLog(id: string, jobName: string) {
    return apiFetch<{
      jobName: string;
      status: string;
      exitCode: number | null;
      log: string;
      truncated: boolean;
    }>(`/api/scans/${encodeURIComponent(id)}/jobs/${encodeURIComponent(jobName)}/logs`);
  },
  listScanArtifacts(id: string) {
    return apiFetch<{
      scanId: string;
      artifacts: ScanArtifactRecord[];
      retentionExpired?: boolean;
      retentionDays?: number | null;
    }>(
      `/api/scans/${encodeURIComponent(id)}/artifacts`,
    );
  },
  createScan(payload: {
    projectId?: string | null;
    repoUrl: string;
    branch: string;
    templateId?: string | null;
    yamlOverride?: string | null;
    credentialId?: string | null;
    ignorePaths?: string[];
  }) {
    return apiFetch<{ scan: ScanRecord }>('/api/scans', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  cancelScan(id: string) {
    return apiFetch<{ scan: ScanRecord }>(`/api/scans/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
    });
  },
  retryDefectDojo(id: string) {
    return apiFetch<{ queued: boolean; scanId: string }>(
      `/api/scans/${encodeURIComponent(id)}/retry-dojo`,
      { method: 'POST' },
    );
  },

  // Templates & Sources
  listTemplateSources() {
    return apiFetch<{ sources: TemplateSourceRecord[] }>('/api/template-sources');
  },
  createTemplateSource(payload: {
    name: string;
    gitUrl: string;
    branch: string;
    credentialId?: string | null;
  }) {
    return apiFetch<{ source: TemplateSourceRecord }>('/api/template-sources', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  updateTemplateSource(
    id: string,
    payload: {
      name?: string;
      gitUrl?: string;
      branch?: string;
      credentialId?: string | null;
    },
  ) {
    return apiFetch<{ source: TemplateSourceRecord }>(
      `/api/template-sources/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    );
  },
  deleteTemplateSource(id: string, options?: { deleteTemplates?: boolean }) {
    const qs = options?.deleteTemplates ? '?deleteTemplates=true' : '';
    return apiFetch<{ deleted: boolean; deletedTemplatesCount: number }>(
      `/api/template-sources/${encodeURIComponent(id)}${qs}`,
      {
        method: 'DELETE',
      },
    );
  },
  syncTemplateSource(id: string) {
    return apiFetch<{
      source: TemplateSourceRecord;
      syncedCount: number;
      templates: TemplateRecord[];
    }>(`/api/template-sources/${encodeURIComponent(id)}/sync`, {
      method: 'POST',
    });
  },
  listTemplates() {
    return apiFetch<{ templates: TemplateRecord[] }>('/api/templates');
  },
  createTemplate(payload: { folderPath: string; name: string; yamlContent: string }) {
    return apiFetch<{ template: TemplateRecord }>('/api/templates', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  updateTemplate(
    id: string,
    payload: { folderPath?: string; name?: string; yamlContent?: string },
  ) {
    return apiFetch<{ template: TemplateRecord }>(`/api/templates/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },
  deleteTemplate(id: string) {
    return apiFetch<{ deleted: boolean }>(`/api/templates/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
  async validateTemplate(yamlContent: string): Promise<TemplateValidationResponse> {
    try {
      return await apiFetch<TemplateValidationResponse>('/api/templates/validate', {
        method: 'POST',
        body: JSON.stringify({ yamlContent }),
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 400) {
        return {
          valid: false,
          error: err.message,
        };
      }
      throw err;
    }
  },

  // Credentials
  listCredentials() {
    return apiFetch<{ credentials: CredentialRecord[] }>('/api/credentials');
  },
  createCredential(payload: {
    name: string;
    type: CredentialType;
    description?: string | null;
    expiresAt?: string | null;
    payload: string | Record<string, unknown>;
  }) {
    return apiFetch<{ credential: CredentialRecord }>('/api/credentials', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  updateCredential(
    id: string,
    payload: {
      name?: string;
      description?: string | null;
      expiresAt?: string | null;
      payload?: string | Record<string, unknown>;
    },
  ) {
    return apiFetch<{ credential: CredentialRecord }>(
      `/api/credentials/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    );
  },
  testCredential(payload: {
    credentialId?: string;
    type?: CredentialType;
    payload?: string | Record<string, unknown>;
    testUrl?: string;
  }) {
    return apiFetch<{ ok: boolean; message: string }>('/api/credentials/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  claimCredential(id: string) {
    return apiFetch<{ id: string; createdBy: string }>(
      `/api/credentials/${encodeURIComponent(id)}/claim`,
      { method: 'POST' },
    );
  },
  listSecretShares(id: string) {
    return apiFetch<{ members: SecretShareMember[] }>(
      `/api/credentials/${encodeURIComponent(id)}/shares`,
    );
  },
  setSecretShares(id: string, userIds: string[]) {
    return apiFetch<{ members: SecretShareMember[] }>(
      `/api/credentials/${encodeURIComponent(id)}/shares`,
      { method: 'PUT', body: JSON.stringify({ userIds }) },
    );
  },
  deleteCredential(id: string) {
    return apiFetch<void>(`/api/credentials/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // Git
  listRemoteBranches(repoUrl: string, credentialId?: string | null) {
    const params = new URLSearchParams({ repoUrl });
    if (credentialId) {
      params.set('credentialId', credentialId);
    }
    return apiFetch<{ branches: string[] }>(`/api/git/branches?${params.toString()}`);
  },
  fetchGitProviderRepos(payload: {
    provider: 'github' | 'gitlab';
    baseUrl?: string | null;
    credentialId: string;
    search?: string;
    page?: number;
    perPage?: number;
    fetchAll?: boolean;
  }) {
    return apiFetch<{
      repos: DiscoveredGitRepo[];
      page: number;
      perPage: number;
      hasMore: boolean;
      truncated?: boolean;
    }>('/api/git/provider-repos', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // Project Groups
  listProjectGroups() {
    return apiFetch<{ groups: ProjectGroupRecord[]; ungroupedCount: number }>(
      '/api/project-groups',
    );
  },
  createProjectGroup(payload: {
    name: string;
    description?: string | null;
    color?: ProjectGroupColor;
  }) {
    return apiFetch<{ group: ProjectGroupRecord }>('/api/project-groups', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  updateProjectGroup(
    id: string,
    payload: {
      name?: string;
      description?: string | null;
      color?: ProjectGroupColor;
    },
  ) {
    return apiFetch<{ group: ProjectGroupRecord }>(
      `/api/project-groups/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    );
  },
  deleteProjectGroup(id: string) {
    return apiFetch<void>(`/api/project-groups/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // Projects
  listProjects(groupId?: string) {
    const query = groupId ? `?groupId=${encodeURIComponent(groupId)}` : '';
    return apiFetch<{ projects: ProjectRecord[] }>(`/api/projects${query}`);
  },
  getProject(id: string) {
    return apiFetch<{ project: ProjectRecord; scans: ScanRecord[] }>(
      `/api/projects/${encodeURIComponent(id)}`,
    );
  },
  createProject(payload: {
    name?: string;
    repoUrl: string;
    defaultBranch?: string;
    defaultTemplateId?: string | null;
    defaultCredentialId?: string | null;
    groupId?: string | null;
    ignorePaths?: string[] | null;
  }) {
    return apiFetch<{ project: ProjectRecord }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  updateProject(
    id: string,
    payload: {
      name?: string;
      repoUrl?: string;
      defaultBranch?: string;
      defaultTemplateId?: string | null;
      defaultCredentialId?: string | null;
      groupId?: string | null;
      ignorePaths?: string[] | null;
    },
  ) {
    return apiFetch<{ project: ProjectRecord }>(`/api/projects/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  bulkImportProjects(payload: {
    repos: Array<{
      name?: string;
      repoUrl: string;
      defaultBranch?: string;
      namespace?: string;
    }>;
    credentialId?: string | null;
    defaultTemplateId?: string | null;
    groupMode: 'none' | 'existing' | 'new' | 'auto_namespace';
    groupId?: string | null;
    newGroupName?: string;
    newGroupColor?: ProjectGroupColor;
  }) {
    return apiFetch<{
      created: ProjectRecord[];
      skipped: Array<{ repoUrl: string; reason: string }>;
      createdGroups: ProjectGroupRecord[];
    }>('/api/projects/bulk-import', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  listProjectMembers(id: string) {
    return apiFetch<{ members: ProjectMember[] }>(`/api/projects/${encodeURIComponent(id)}/members`);
  },
  addProjectMember(id: string, email: string, role: ProjectRole) {
    return apiFetch<{ member: ProjectMember }>(`/api/projects/${encodeURIComponent(id)}/members`, {
      method: 'POST',
      body: JSON.stringify({ email, role }),
    });
  },
  setProjectMemberRole(id: string, userId: string, role: ProjectRole) {
    return apiFetch<unknown>(
      `/api/projects/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`,
      { method: 'PATCH', body: JSON.stringify({ role }) },
    );
  },
  removeProjectMember(id: string, userId: string) {
    return apiFetch<void>(
      `/api/projects/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`,
      { method: 'DELETE' },
    );
  },
  listProjectSecrets(id: string) {
    return apiFetch<{ secrets: ProjectScannerSecret[] }>(
      `/api/projects/${encodeURIComponent(id)}/scanner-secrets`,
    );
  },
  setProjectSecrets(id: string, credentialIds: string[]) {
    return apiFetch<{ secrets: ProjectScannerSecret[] }>(
      `/api/projects/${encodeURIComponent(id)}/scanner-secrets`,
      { method: 'PUT', body: JSON.stringify({ credentialIds }) },
    );
  },
  listSchedules(id: string) {
    return apiFetch<SchedulesResponse>(`/api/projects/${encodeURIComponent(id)}/schedules`);
  },
  createSchedule(id: string, input: ScheduleInput) {
    return apiFetch<SchedulesResponse>(`/api/projects/${encodeURIComponent(id)}/schedules`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  updateSchedule(id: string, scheduleId: string, input: ScheduleInput) {
    return apiFetch<SchedulesResponse>(
      `/api/projects/${encodeURIComponent(id)}/schedules/${encodeURIComponent(scheduleId)}`,
      { method: 'PUT', body: JSON.stringify(input) },
    );
  },
  setScheduleEnabled(id: string, scheduleId: string, enabled: boolean) {
    return apiFetch<SchedulesResponse>(
      `/api/projects/${encodeURIComponent(id)}/schedules/${encodeURIComponent(scheduleId)}`,
      { method: 'PATCH', body: JSON.stringify({ enabled }) },
    );
  },
  deleteSchedule(id: string, scheduleId: string) {
    return apiFetch<void>(
      `/api/projects/${encodeURIComponent(id)}/schedules/${encodeURIComponent(scheduleId)}`,
      { method: 'DELETE' },
    );
  },
  listNotificationChannels(id: string) {
    return apiFetch<NotificationChannelsResponse>(
      `/api/projects/${encodeURIComponent(id)}/notifications`,
    );
  },
  createNotificationChannel(
    id: string,
    input: NotificationChannelInput & { type: NotificationChannelType },
  ) {
    return apiFetch<NotificationChannelsResponse>(
      `/api/projects/${encodeURIComponent(id)}/notifications`,
      { method: 'POST', body: JSON.stringify(input) },
    );
  },
  updateNotificationChannel(id: string, channelId: string, input: NotificationChannelInput) {
    return apiFetch<NotificationChannelsResponse>(
      `/api/projects/${encodeURIComponent(id)}/notifications/${encodeURIComponent(channelId)}`,
      { method: 'PUT', body: JSON.stringify(input) },
    );
  },
  testNotificationChannel(id: string, channelId: string) {
    return apiFetch<NotificationChannelsResponse>(
      `/api/projects/${encodeURIComponent(id)}/notifications/${encodeURIComponent(channelId)}/test`,
      { method: 'POST' },
    );
  },
  deleteNotificationChannel(id: string, channelId: string) {
    return apiFetch<void>(
      `/api/projects/${encodeURIComponent(id)}/notifications/${encodeURIComponent(channelId)}`,
      { method: 'DELETE' },
    );
  },
  deleteProject(id: string) {
    return apiFetch<void>(`/api/projects/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // Settings / System Policy
  getPolicy() {
    return apiFetch<PolicyResponse>('/api/settings/policy');
  },
  updatePolicy(payload: {
    imageAllowlist?: string[];
    egressAllowlist?: string[];
    resourceLimits?: ResourceLimitsConfig;
    defectdojoConfig?: DefectDojoConfig;
    defaultTimezone?: string;
  }) {
    return apiFetch<PolicyResponse>('/api/settings/policy', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },
};
