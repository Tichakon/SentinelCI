import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { buildSparseCheckoutContent, normalizeIgnorePaths } from '@scanner/pipeline-core';

const execFileAsync = promisify(execFile);

const ALLOWED_PROTOCOLS = new Set(['https:', 'ssh:']);

export interface SafeCloneResult {
  commitSha: string;
}

export type GitCloneCredentials =
  | { type: 'git_pat'; username?: string; token: string }
  | { type: 'git_ssh'; privateKey: string; passphrase?: string };

export function validateCloneUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('-')) {
    throw new Error('Invalid repository URL: must start with https:// or ssh://');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid repository URL: malformed URL');
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(
      'Invalid repository URL: only https:// and ssh:// protocols are allowed',
    );
  }

  if (!parsed.hostname) {
    throw new Error('Invalid repository URL: missing hostname');
  }

  // Strip any pre-existing embedded credentials from the canonical URL
  parsed.username = '';
  parsed.password = '';
  return parsed.toString();
}

function injectHttpsToken(
  sanitizedUrl: string,
  gitToken?: string,
  gitUsername?: string,
): string {
  if (!gitToken) {
    return sanitizedUrl;
  }
  const parsed = new URL(sanitizedUrl);
  if (parsed.protocol === 'https:') {
    parsed.username = encodeURIComponent(gitUsername?.trim() || 'oauth2');
    parsed.password = encodeURIComponent(gitToken);
  }
  return parsed.toString();
}

function redactToken(message: string, gitToken?: string): string {
  if (!gitToken) {
    return message;
  }
  const encoded = encodeURIComponent(gitToken);
  return message
    .split(gitToken)
    .join('[MASKED]')
    .split(encoded)
    .join('[MASKED]');
}

async function stripEmbeddedTokenFromGitConfig(
  targetDir: string,
  sanitizedUrl: string,
  gitToken?: string,
): Promise<void> {
  // First update remote origin via git CLI
  try {
    await execFileAsync('git', ['remote', 'set-url', 'origin', sanitizedUrl], {
      cwd: targetDir,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      timeout: 15_000,
    });
  } catch {
    // Fall through to direct .git/config scrubbing
  }

  // Double-check and scrub .git/config directly so no token remains on disk
  const gitConfigPath = join(targetDir, '.git', 'config');
  try {
    const rawConfig = await readFile(gitConfigPath, 'utf8');
    let cleaned = rawConfig.replace(
      /(https?:\/\/)([^/\s@:]+(?::[^/\s@]+)?@)/gi,
      '$1',
    );
    if (gitToken) {
      cleaned = redactToken(cleaned, gitToken);
    }
    if (cleaned !== rawConfig) {
      await writeFile(gitConfigPath, cleaned, 'utf8');
    }
  } catch {
    // Ignore if .git/config does not exist
  }
}

export function buildCloneArgs(
  branch: string,
  cloneUrl: string,
  targetDir: string,
  noCheckout: boolean,
): string[] {
  return [
    'clone',
    '--depth',
    '1',
    '--no-recurse-submodules',
    ...(noCheckout ? ['--no-checkout'] : []),
    '--branch',
    branch,
    '--',
    cloneUrl,
    targetDir,
  ];
}

/**
 * Adds a hint to clone errors that users can fix themselves. Linux limits a single file name
 * to 255 bytes (Thai characters take 3 bytes each), so long names from Windows repos fail to check out.
 */
export function withCloneHint(message: string): string {
  if (/Filename too long/i.test(message)) {
    return (
      `${message}\n` +
      'Hint: a file name in this repository is longer than 255 bytes (Linux limit; Thai characters ' +
      'count as 3 bytes each). Add the folder or file to "Ignore paths" for this scan/project to skip it, ' +
      'or shorten the file name in the repository.'
    );
  }
  return message;
}

/**
 * Populates the working tree of a repository cloned with --no-checkout, skipping `ignorePaths`
 * (git sparse-checkout, non-cone mode). Patterns are written to `.git/info/sparse-checkout` as
 * a file, never passed to git as arguments. Ignored files are never written to disk.
 */
export async function checkoutWithIgnorePaths(
  targetDir: string,
  ignorePaths: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const paths = normalizeIgnorePaths(ignorePaths);
  const gitDir = join(targetDir, '.git');
  await mkdir(join(gitDir, 'info'), { recursive: true });
  await writeFile(join(gitDir, 'info', 'sparse-checkout'), buildSparseCheckoutContent(paths), 'utf8');
  const opts = { cwd: targetDir, env, timeout: 120_000, maxBuffer: 10 * 1024 * 1024 };
  await execFileAsync('git', ['config', 'core.sparseCheckout', 'true'], opts);
  await execFileAsync('git', ['config', 'core.sparseCheckoutCone', 'false'], opts);
  await execFileAsync('git', ['read-tree', '-mu', 'HEAD'], opts);
}

export async function safeGitClone(
  repoUrl: string,
  branch: string,
  targetDir: string,
  gitCreds?: GitCloneCredentials,
  options?: { ignorePaths?: readonly string[] | null },
): Promise<SafeCloneResult> {
  const sanitizedUrl = validateCloneUrl(repoUrl);
  const safeBranch = branch.trim();
  if (!safeBranch || safeBranch.startsWith('-')) {
    throw new Error('Invalid branch name');
  }
  // Validate again here: the worker must not trust values stored by other components
  const ignorePaths = normalizeIgnorePaths(options?.ignorePaths ?? []);

  const gitToken = gitCreds?.type === 'git_pat' ? gitCreds.token : undefined;
  const gitUsername = gitCreds?.type === 'git_pat' ? gitCreds.username : undefined;
  const cloneUrl = injectHttpsToken(sanitizedUrl, gitToken, gitUsername);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
  };

  let sshKeyDir: string | undefined;
  try {
    if (gitCreds?.type === 'git_ssh' && gitCreds.privateKey) {
      sshKeyDir = await mkdtemp(join(tmpdir(), 'scanner-ssh-'));
      const keyPath = join(sshKeyDir, 'id_key');
      await writeFile(keyPath, gitCreds.privateKey, { mode: 0o600 });
      env.GIT_SSH_COMMAND = `ssh -i "${keyPath}" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o BatchMode=yes`;
    }

    await execFileAsync(
      'git',
      buildCloneArgs(safeBranch, cloneUrl, targetDir, ignorePaths.length > 0),
      {
        env,
        timeout: 120_000,
        maxBuffer: 10 * 1024 * 1024,
      },
    );
    if (ignorePaths.length > 0) {
      await checkoutWithIgnorePaths(targetDir, ignorePaths, env);
    }
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    throw new Error(`Git clone failed: ${withCloneHint(redactToken(rawMsg, gitToken))}`);
  } finally {
    // Always attempt to scrub any embedded token from .git/config and remove temp SSH key
    await stripEmbeddedTokenFromGitConfig(targetDir, sanitizedUrl, gitToken);
    if (sshKeyDir) {
      await rm(sshKeyDir, { recursive: true, force: true });
    }
  }

  const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
    cwd: targetDir,
    env,
    timeout: 15_000,
  });

  return {
    commitSha: stdout.trim(),
  };
}
