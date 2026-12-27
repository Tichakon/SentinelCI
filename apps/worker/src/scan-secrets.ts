import { and, asc, eq, or } from 'drizzle-orm';
import {
  credentials,
  decryptSecret,
  parseGitPatPayload,
  parseGitSshPayload,
  type Database,
} from '@scanner/db';
import type { GitCloneCredentials } from './clone.js';

export interface ResolvedSecrets {
  gitCreds?: GitCloneCredentials;
  scannerEnv: Record<string, string>;
  secretsToMask: string[];
}

export interface ScanSecretScope {
  vaultMasterKey: string;
  /** `scans.created_by`. Without an owner no scanner secret is injected. */
  scanOwnerId?: string | null;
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

/**
 * Resolves the secrets one scan may use. Users write the commands that run in a job, so every
 * injected value must be treated as readable by the user who created the scan: masking log output
 * is not a security boundary. Only scanner secrets owned by that user are injected.
 */
export async function resolveScanSecrets(
  db: Database,
  scope: ScanSecretScope,
): Promise<ResolvedSecrets> {
  const { scanOwnerId, scanCredentialId, dojoCredentialId } = scope;
  const result: ResolvedSecrets = { scannerEnv: {}, secretsToMask: [] };

  const conditions = [
    ...(scanCredentialId ? [eq(credentials.id, scanCredentialId)] : []),
    ...(dojoCredentialId ? [eq(credentials.id, dojoCredentialId)] : []),
    ...(scanOwnerId
      ? [and(eq(credentials.type, 'scanner_secret'), eq(credentials.createdBy, scanOwnerId))]
      : []),
  ];
  if (conditions.length === 0) {
    return result;
  }

  const rows = await db
    .select()
    .from(credentials)
    .where(or(...conditions))
    .orderBy(asc(credentials.createdAt), asc(credentials.id));

  for (const row of rows) {
    const isDojoCredential = Boolean(dojoCredentialId) && row.id === dojoCredentialId;
    const isSelectedGitCredential =
      Boolean(scanCredentialId) && row.id === scanCredentialId && row.type !== 'scanner_secret';
    // Re-checked here so that a change to the query alone cannot leak another user's secret
    const isOwnScannerSecret =
      row.type === 'scanner_secret' && Boolean(scanOwnerId) && row.createdBy === scanOwnerId;
    if (!isDojoCredential && !isSelectedGitCredential && !isOwnScannerSecret) {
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

    const parsed = parseCredentialPayload(plaintext);
    if (typeof parsed === 'string' && parsed.length > 0) {
      const envName = row.name.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
      if (envName) {
        result.scannerEnv[envName] = parsed;
      }
      result.secretsToMask.push(parsed);
    } else if (typeof parsed === 'object' && parsed !== null) {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === 'string' && v.length > 0) {
          result.scannerEnv[k] = v;
          result.secretsToMask.push(v);
        }
      }
    }
  }

  return result;
}
