import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';
import { assertSafeDnsResolution, isBlockedHostname } from './url-safety.js';

const execFileAsync = promisify(execFile);

export interface SyncedTemplateFile {
  folderPath: string;
  name: string;
  yamlContent: string;
  commitSha: string;
}

export interface GitSyncCredentials {
  type: 'git_pat' | 'git_ssh';
  token?: string;
  username?: string;
  privateKey?: string;
}

const ALLOWED_GIT_PROTOCOLS = new Set(['https:', 'ssh:']);

export function validateGitUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('-')) {
    throw new Error('Invalid Git URL: must start with https:// or ssh://');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid Git URL: malformed URL');
  }

  if (!ALLOWED_GIT_PROTOCOLS.has(parsed.protocol)) {
    throw new Error('Invalid Git URL: only https:// and ssh:// protocols are allowed');
  }

  if (!parsed.hostname) {
    throw new Error('Invalid Git URL: missing hostname');
  }

  if (parsed.protocol === 'https:' && (parsed.username || parsed.password)) {
    throw new Error(
      'Invalid Git URL: embedded credentials are not allowed; use Credentials Vault instead',
    );
  }

  if (parsed.protocol === 'ssh:' && parsed.password) {
    throw new Error(
      'Invalid Git URL: embedded password is not allowed; use Credentials Vault instead',
    );
  }

  if (isBlockedHostname(parsed.hostname)) {
    throw new Error('Invalid Git URL: host is not allowed for security reasons');
  }

  return parsed.toString();
}

function buildAuthenticatedUrl(gitUrl: string, creds?: GitSyncCredentials): string {
  if (!creds || creds.type !== 'git_pat' || !creds.token) {
    return gitUrl;
  }
  const parsed = new URL(gitUrl);
  if (parsed.protocol === 'https:') {
    parsed.username = encodeURIComponent(creds.username ?? 'oauth2');
    parsed.password = encodeURIComponent(creds.token);
  }
  return parsed.toString();
}

/**
 * Replace every occurrence of the given secrets (raw and URL-encoded) with [MASKED].
 * Used on git error output, which can echo the authenticated clone URL or token.
 */
export function redactSecrets(
  text: string,
  secrets: Array<string | null | undefined>,
): string {
  const candidates = secrets
    .filter((s): s is string => typeof s === 'string' && s.length > 0)
    .flatMap((s) => [s, encodeURIComponent(s)]);

  // Longest first so a full URL is masked before its embedded token.
  candidates.sort((a, b) => b.length - a.length);

  let result = text;
  for (const secret of candidates) {
    result = result.split(secret).join('[MASKED]');
  }
  return result;
}

export function parseCredentialForGit(
  type: string,
  decrypted: string,
): GitSyncCredentials | undefined {
  if (type !== 'git_pat' && type !== 'git_ssh') {
    return undefined;
  }

  try {
    const parsed = JSON.parse(decrypted) as Record<string, unknown>;
    if (type === 'git_pat') {
      return {
        type: 'git_pat',
        token: typeof parsed.token === 'string' ? parsed.token : undefined,
        username: typeof parsed.username === 'string' ? parsed.username : undefined,
      };
    }
    return {
      type: 'git_ssh',
      privateKey:
        typeof parsed.privateKey === 'string' ? parsed.privateKey : undefined,
    };
  } catch {
    if (type === 'git_pat') {
      return { type: 'git_pat', token: decrypted };
    }
    return { type: 'git_ssh', privateKey: decrypted };
  }
}

/**
 * Parse `git ls-remote --heads` output into a unique, sorted list of branch names.
 * `main` and `master` are placed first because they are the most common defaults.
 */
export function parseLsRemoteHeads(stdout: string): string[] {
  const names = new Set<string>();
  for (const line of stdout.split('\n')) {
    const match = line.trim().match(/^[0-9a-f]{40,64}\s+refs\/heads\/(.+)$/i);
    if (match) {
      names.add(match[1]);
    }
  }

  const priority = ['main', 'master'];
  const rank = (name: string) => {
    const idx = priority.indexOf(name);
    return idx === -1 ? priority.length : idx;
  };

  return Array.from(names).sort((a, b) => {
    const diff = rank(a) - rank(b);
    if (diff !== 0) {
      return diff;
    }
    return a.localeCompare(b);
  });
}

/**
 * List remote branch names for a repository without cloning it.
 * Raw git output is never surfaced because it can contain the authenticated URL / token.
 */
export async function listRemoteBranches(options: {
  gitUrl: string;
  credentials?: GitSyncCredentials;
}): Promise<string[]> {
  const safeUrl = validateGitUrl(options.gitUrl);
  await assertSafeDnsResolution(new URL(safeUrl).hostname);
  const workDir = await mkdtemp(join(tmpdir(), 'scanner-branches-'));

  try {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
    };

    if (options.credentials?.type === 'git_ssh' && options.credentials.privateKey) {
      const keyPath = join(workDir, 'id_key');
      await writeFile(keyPath, options.credentials.privateKey, { mode: 0o600 });
      env.GIT_SSH_COMMAND = `ssh -i "${keyPath}" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new`;
    }

    const remoteUrl = buildAuthenticatedUrl(safeUrl, options.credentials);

    try {
      const { stdout } = await execFileAsync(
        'git',
        ['ls-remote', '--heads', remoteUrl],
        { env, timeout: 30_000, maxBuffer: 1024 * 1024 },
      );
      return parseLsRemoteHeads(stdout);
    } catch {
      throw new Error('Failed to list branches: check the repository URL and credential');
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

async function walkYamlFiles(rootDir: string, currentDir: string): Promise<string[]> {
  const entries = await readdir(currentDir, { withFileTypes: true });
  const results: string[] = [];

  for (const entry of entries) {
    if (entry.name === '.git') {
      continue;
    }
    const fullPath = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      const nested = await walkYamlFiles(rootDir, fullPath);
      results.push(...nested);
    } else if (entry.isFile()) {
      const lower = entry.name.toLowerCase();
      if (lower.endsWith('.yml') || lower.endsWith('.yaml')) {
        results.push(fullPath);
      }
    }
  }

  return results;
}

export async function syncTemplatesFromGit(options: {
  gitUrl: string;
  branch: string;
  credentials?: GitSyncCredentials;
}): Promise<{ commitSha: string; files: SyncedTemplateFile[] }> {
  const safeUrl = validateGitUrl(options.gitUrl);
  await assertSafeDnsResolution(new URL(safeUrl).hostname);
  const branch = options.branch.trim() || 'main';
  if (branch.startsWith('-')) {
    throw new Error('Invalid branch name');
  }

  const workDir = await mkdtemp(join(tmpdir(), 'scanner-tpl-sync-'));
  const repoDir = join(workDir, 'repo');

  try {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
    };

    if (options.credentials?.type === 'git_ssh' && options.credentials.privateKey) {
      const keyPath = join(workDir, 'id_key');
      await writeFile(keyPath, options.credentials.privateKey, { mode: 0o600 });
      env.GIT_SSH_COMMAND = `ssh -i "${keyPath}" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new`;
    }

    const cloneUrl = buildAuthenticatedUrl(safeUrl, options.credentials);

    try {
      await execFileAsync(
        'git',
        [
          'clone',
          '--depth',
          '1',
          '--no-recurse-submodules',
          '--branch',
          branch,
          '--',
          cloneUrl,
          repoDir,
        ],
        { env, timeout: 60_000 },
      );
    } catch (err) {
      // execFile errors contain the full command line (incl. the PAT in the clone URL)
      // and git stderr, so mask every credential before the message leaves this function.
      const raw = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Failed to clone template repository: ${redactSecrets(raw, [
          cloneUrl,
          safeUrl,
          options.credentials?.token,
          options.credentials?.privateKey,
        ])}`,
      );
    }

    const { stdout: shaOut } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
      cwd: repoDir,
      env,
      timeout: 10_000,
    });
    const commitSha = shaOut.trim();

    const yamlPaths = await walkYamlFiles(repoDir, repoDir);
    const files: SyncedTemplateFile[] = [];

    for (const filePath of yamlPaths) {
      const relPath = relative(repoDir, filePath).replaceAll('\\', '/');
      const parts = relPath.split('/');
      const fileName = parts[parts.length - 1] ?? relPath;
      const folderPath = parts.length > 1 ? parts.slice(0, -1).join('/') : '/';
      const name = fileName.replace(/\.(ya?ml)$/i, '');
      const yamlContent = await readFile(filePath, 'utf8');

      files.push({
        folderPath,
        name,
        yamlContent,
        commitSha,
      });
    }

    return { commitSha, files };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
