import type { CredentialType } from './schema.js';

export type RawCredentialPayload = string | Record<string, unknown>;

export interface GitPatPayload {
  username?: string;
  token: string;
}

export interface GitSshPayload {
  privateKey: string;
  passphrase?: string;
}

export interface CredentialValidationResult {
  valid: boolean;
  error?: string;
}

const SSH_PRIVATE_KEY_HEADER = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const SSH_PRIVATE_KEY_FOOTER = /-----END [A-Z0-9 ]*PRIVATE KEY-----/;

function normalizeLineEndings(input: string): string {
  return input.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function tryParseJsonObject(plaintext: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(plaintext) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Plain string legacy payload
  }
  return null;
}

function pickNonEmptyString(
  record: Record<string, unknown>,
  keys: string[],
): string | undefined {
  for (const key of keys) {
    const val = record[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

export function validateCredentialPayload(
  type: CredentialType,
  payload: RawCredentialPayload,
): CredentialValidationResult {
  if (type === 'git_pat') {
    if (typeof payload === 'string') {
      if (payload.trim().length === 0) {
        return { valid: false, error: 'Git PAT token must not be empty' };
      }
      return { valid: true };
    }
    const token = pickNonEmptyString(payload, ['token', 'pat', 'password']);
    if (!token) {
      return { valid: false, error: 'Git PAT requires a non-empty token' };
    }
    return { valid: true };
  }

  if (type === 'git_ssh') {
    const rawKey =
      typeof payload === 'string'
        ? payload
        : typeof payload.privateKey === 'string'
          ? payload.privateKey
          : typeof payload.sshKey === 'string'
            ? payload.sshKey
            : '';

    const normalized = normalizeLineEndings(rawKey).trim();
    if (!normalized) {
      return { valid: false, error: 'SSH private key must not be empty' };
    }
    if (
      !SSH_PRIVATE_KEY_HEADER.test(normalized) ||
      !SSH_PRIVATE_KEY_FOOTER.test(normalized)
    ) {
      return {
        valid: false,
        error:
          'SSH private key must contain valid PEM header and footer (-----BEGIN ... PRIVATE KEY-----)',
      };
    }
    return { valid: true };
  }

  if (type === 'scanner_secret') {
    if (typeof payload === 'string') {
      if (payload.trim().length === 0) {
        return { valid: false, error: 'Scanner secret must not be empty' };
      }
      return { valid: true };
    }
    const entries = Object.entries(payload).filter(
      ([k, v]) => k.trim().length > 0 && typeof v === 'string' && v.trim().length > 0,
    );
    if (entries.length === 0) {
      return {
        valid: false,
        error: 'Scanner secret must contain at least one non-empty key-value pair',
      };
    }
    return { valid: true };
  }

  return { valid: false, error: `Unsupported credential type: ${String(type)}` };
}

export function normalizeCredentialPayload(
  type: CredentialType,
  payload: RawCredentialPayload,
): string {
  if (type === 'git_pat') {
    if (typeof payload === 'string') {
      return payload.trim();
    }
    const token = pickNonEmptyString(payload, ['token', 'pat', 'password']) ?? '';
    const username = pickNonEmptyString(payload, ['username', 'user']);
    const normalized: GitPatPayload = username ? { username, token } : { token };
    return JSON.stringify(normalized);
  }

  if (type === 'git_ssh') {
    const rawKey =
      typeof payload === 'string'
        ? payload
        : typeof payload.privateKey === 'string'
          ? payload.privateKey
          : typeof payload.sshKey === 'string'
            ? payload.sshKey
            : '';
    const privateKey = `${normalizeLineEndings(rawKey).trim()}\n`;
    const passphrase =
      typeof payload === 'object' && payload !== null
        ? pickNonEmptyString(payload, ['passphrase'])
        : undefined;
    const normalized: GitSshPayload = passphrase
      ? { privateKey, passphrase }
      : { privateKey };
    return JSON.stringify(normalized);
  }

  if (typeof payload === 'string') {
    return payload.trim();
  }

  const cleaned: Record<string, string> = {};
  for (const [k, v] of Object.entries(payload)) {
    const key = k.trim();
    if (key && typeof v === 'string' && v.trim().length > 0) {
      cleaned[key] = v.trim();
    }
  }
  return JSON.stringify(cleaned);
}

export function parseGitPatPayload(plaintext: string): GitPatPayload | undefined {
  const trimmed = plaintext.trim();
  if (!trimmed) {
    return undefined;
  }
  const obj = tryParseJsonObject(trimmed);
  if (obj) {
    const token = pickNonEmptyString(obj, ['token', 'pat', 'password', 'apiToken']);
    if (!token) {
      return undefined;
    }
    const username = pickNonEmptyString(obj, ['username', 'user']);
    return { username, token };
  }
  return { username: undefined, token: trimmed };
}

export function parseGitSshPayload(plaintext: string): GitSshPayload | undefined {
  const trimmed = plaintext.trim();
  if (!trimmed) {
    return undefined;
  }
  const obj = tryParseJsonObject(trimmed);
  if (obj) {
    const rawKey =
      typeof obj.privateKey === 'string'
        ? obj.privateKey
        : typeof obj.sshKey === 'string'
          ? obj.sshKey
          : undefined;
    if (!rawKey || !rawKey.trim()) {
      return undefined;
    }
    const passphrase = pickNonEmptyString(obj, ['passphrase']);
    return {
      privateKey: `${normalizeLineEndings(rawKey).trim()}\n`,
      passphrase,
    };
  }
  return { privateKey: `${normalizeLineEndings(trimmed)}\n` };
}

export function parseScannerSecretPayload(plaintext: string): Record<string, string> {
  const trimmed = plaintext.trim();
  if (!trimmed) {
    return {};
  }
  const obj = tryParseJsonObject(trimmed);
  if (obj) {
    const result: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === 'string' && v.trim().length > 0) {
        result[k] = v.trim();
      }
    }
    return result;
  }
  return { token: trimmed };
}

/** Environment variables a scanner secret becomes in a job: its keys, or its name for plain text. */
export function scannerSecretEnv(name: string, plaintext: string): Record<string, string> {
  const trimmed = plaintext.trim();
  const obj = tryParseJsonObject(trimmed);
  if (obj) {
    return Object.fromEntries(
      Object.entries(obj).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0,
      ),
    );
  }
  const key = name.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  return trimmed && key ? { [key]: trimmed } : {};
}
