import { and, asc, eq, inArray, or } from 'drizzle-orm';
import {
  credentials,
  credentialShares,
  decryptSecret,
  parseGitPatPayload,
  parseGitSshPayload,
  projectMembers,
  projectScannerSecrets,
  scannerSecretEnv,
  users,
  type Database,
} from '@scanner/db';
import type { GitCloneCredentials } from './clone.js';
import { maskSecrets } from './runner.js';

export interface ResolvedSecrets {
  gitCreds?: GitCloneCredentials;
  scannerEnv: Record<string, string>;
  secretsToMask: string[];
  /** Names only, never values: shown in the scan log. */
  injected: Array<{ name: string; keys: string[] }>;
  warnings: string[];
}

export interface ScanSecretScope {
  vaultMasterKey: string;
  /** `scans.created_by`. Without an owner no scanner secret is injected. */
  scanOwnerId?: string | null;
  /** `scans.project_id`. Only secrets bound to this project are injected. */
  projectId?: string | null;
  scanCredentialId?: string | null;
  /** Credential used by the worker itself to upload to DefectDojo; masked, never injected. */
  dojoCredentialId?: string | null;
}

function parseCredentialPayload(plaintext: string): unknown {
  const trimmed = plaintext.trim();
  if (trimmed.startsWith('{')) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

export function extractTokenFromPayload(plaintext: string): string | undefined {
  const parsed = parseCredentialPayload(plaintext);
  if (typeof parsed === 'string') {
    return parsed.length > 0 ? parsed : undefined;
  }
  if (typeof parsed === 'object' && parsed !== null) {
    const record = parsed as Record<string, unknown>;
    for (const key of ['token', 'pat', 'apiToken', 'api_token', 'DEFECTDOJO_API_TOKEN', 'password', 'secret']) {
      if (typeof record[key] === 'string' && record[key].length > 0) {
        return record[key];
      }
    }
  }
  return undefined;
}

async function findBoundSecrets(
  db: Database,
  projectId: string,
  ownerId: string,
): Promise<Map<string, { shared: boolean }>> {
  const rows = await db
    .select({ id: projectScannerSecrets.credentialId, sharedWith: credentialShares.userId })
    .from(projectScannerSecrets)
    .innerJoin(users, eq(users.id, ownerId))
    .leftJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, projectScannerSecrets.projectId),
        eq(projectMembers.userId, ownerId),
      ),
    )
    .leftJoin(
      credentialShares,
      and(
        eq(credentialShares.credentialId, projectScannerSecrets.credentialId),
        eq(credentialShares.userId, ownerId),
      ),
    )
    .where(
      and(
        eq(projectScannerSecrets.projectId, projectId),
        // Checked again here: the role may have changed while the scan was waiting in the queue
        or(eq(users.role, 'admin'), inArray(projectMembers.role, ['owner', 'editor'])),
      ),
    );
  return new Map(rows.map((r) => [r.id, { shared: r.sharedWith === ownerId }]));
}

/**
 * Resolves the secrets one scan may use. Users write the commands that run in a job, so every
 * injected value must be treated as readable by the user who created the scan: masking log output
 * is not a security boundary. A scanner secret is injected only when it is bound to the scanned
 * project, that user may currently scan the project, and they own the secret or its owner currently shares it with them.
 */
export async function resolveScanSecrets(
  db: Database,
  scope: ScanSecretScope,
): Promise<ResolvedSecrets> {
  const { scanOwnerId, projectId, scanCredentialId, dojoCredentialId } = scope;
  const result: ResolvedSecrets = { scannerEnv: {}, secretsToMask: [], injected: [], warnings: [] };
  const keyOwner = new Map<string, string>();

  const bound =
    scanOwnerId && projectId
      ? await findBoundSecrets(db, projectId, scanOwnerId)
      : new Map<string, { shared: boolean }>();
  const ids = [scanCredentialId, dojoCredentialId, ...bound.keys()].filter(
    (id): id is string => Boolean(id),
  );
  if (ids.length === 0) {
    return result;
  }

  const rows = await db
    .select()
    .from(credentials)
    .where(inArray(credentials.id, ids))
    .orderBy(asc(credentials.createdAt), asc(credentials.id));

  for (const row of rows) {
    const isDojoCredential = Boolean(dojoCredentialId) && row.id === dojoCredentialId;
    const isSelectedGitCredential =
      Boolean(scanCredentialId) && row.id === scanCredentialId && row.type !== 'scanner_secret';
    const binding = bound.get(row.id);
    // A secret whose owner was deleted is injected into no scan, even if it was shared
    const isUsableScannerSecret =
      row.type === 'scanner_secret' &&
      binding !== undefined &&
      row.createdBy !== null &&
      (row.createdBy === scanOwnerId || binding.shared);
    if (!isDojoCredential && !isSelectedGitCredential && !isUsableScannerSecret) {
      continue;
    }

    let plaintext: string;
    try {
      plaintext = decryptSecret(row.encryptedPayload, scope.vaultMasterKey);
    } catch {
      // Never log the secret value. Name is enough for the admin to re-save the credential.
      console.warn(
        `[worker] Credential "${row.name}" (${row.type}) could not be decrypted with VAULT_MASTER_KEY. Re-save (rotate) it in /settings.`,
      );
      continue;
    }

    if (isDojoCredential) {
      const token = extractTokenFromPayload(plaintext);
      if (token) {
        result.secretsToMask.push(token);
      }
      continue;
    }

    if (isSelectedGitCredential) {
      if (row.type === 'git_pat') {
        const pat = parseGitPatPayload(plaintext);
        if (pat?.token) {
          result.gitCreds = { type: 'git_pat', username: pat.username, token: pat.token };
          result.secretsToMask.push(pat.token);
        }
      } else if (row.type === 'git_ssh') {
        const ssh = parseGitSshPayload(plaintext);
        if (ssh?.privateKey) {
          result.gitCreds = {
            type: 'git_ssh',
            privateKey: ssh.privateKey,
            passphrase: ssh.passphrase,
          };
          result.secretsToMask.push(ssh.privateKey);
          if (ssh.passphrase) {
            result.secretsToMask.push(ssh.passphrase);
          }
        }
      }
      continue;
    }

    const env = scannerSecretEnv(row.name, plaintext);
    for (const [key, value] of Object.entries(env)) {
      const previous = keyOwner.get(key);
      if (previous !== undefined) {
        result.warnings.push(
          `${key} is set by both "${previous}" and "${row.name}"; using "${row.name}" (newest)`,
        );
      }
      keyOwner.set(key, row.name);
      result.scannerEnv[key] = value;
      result.secretsToMask.push(value);
    }
    result.injected.push({ name: row.name, keys: Object.keys(env) });
  }

  return result;
}

/** Log lines naming the injected secrets and their variables. Never contains a value. */
export function describeScanSecrets(resolved: ResolvedSecrets): string {
  const { injected, warnings, secretsToMask } = resolved;
  const used =
    injected.length > 0
      ? injected.map((s) => `${s.name} (${s.keys.join(', ')})`).join('; ')
      : 'none selected for this project';
  const lines = [used, ...warnings.map((w) => `WARNING: ${w}`)];
  return lines.map((l) => `[scanner secrets] ${maskSecrets(l, secretsToMask)}\n`).join('');
}
