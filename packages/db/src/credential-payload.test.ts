import { describe, expect, it } from 'vitest';
import {
  normalizeCredentialPayload,
  parseGitPatPayload,
  parseGitSshPayload,
  parseScannerSecretPayload,
  scannerSecretEnv,
  validateCredentialPayload,
} from './credential-payload.js';

describe('credential-payload', () => {
  describe('validateCredentialPayload & normalizeCredentialPayload', () => {
    it('accepts structured git_pat payload with username and token', () => {
      const result = validateCredentialPayload('git_pat', {
        username: 'gitlab-ci-token',
        token: 'glpat-1234567890',
      });
      expect(result.valid).toBe(true);
      expect(
        normalizeCredentialPayload('git_pat', {
          username: 'gitlab-ci-token',
          token: 'glpat-1234567890',
        }),
      ).toEqual(
        JSON.stringify({
          username: 'gitlab-ci-token',
          token: 'glpat-1234567890',
        }),
      );
    });

    it('accepts legacy plain string for git_pat', () => {
      const result = validateCredentialPayload('git_pat', 'glpat-legacy');
      expect(result.valid).toBe(true);
      expect(parseGitPatPayload('glpat-legacy')).toEqual({
        username: undefined,
        token: 'glpat-legacy',
      });
    });

    it('rejects empty git_pat token', () => {
      const result = validateCredentialPayload('git_pat', {
        username: 'oauth2',
        token: '   ',
      });
      expect(result.valid).toBe(false);
    });

    it('accepts multi-line SSH private key and preserves newlines', () => {
      const key =
        '-----BEGIN OPENSSH PRIVATE KEY-----\nline1\nline2\n-----END OPENSSH PRIVATE KEY-----';
      const result = validateCredentialPayload('git_ssh', {
        privateKey: key,
        passphrase: 'secret',
      });
      expect(result.valid).toBe(true);

      const serialized = normalizeCredentialPayload('git_ssh', {
        privateKey: key,
        passphrase: 'secret',
      });
      const parsed = parseGitSshPayload(serialized);
      expect(parsed?.privateKey).toContain('\nline1\nline2\n');
      expect(parsed?.passphrase).toBe('secret');
    });

    it('rejects invalid SSH private key missing PEM header', () => {
      const result = validateCredentialPayload('git_ssh', {
        privateKey: 'not-a-valid-ssh-key',
      });
      expect(result.valid).toBe(false);
    });

    it('accepts scanner_secret key-value object and rejects empty object', () => {
      expect(
        validateCredentialPayload('scanner_secret', {
          SONAR_TOKEN: 'squ_abc',
          SONAR_HOST_URL: 'https://sonar.internal',
        }).valid,
      ).toBe(true);

      expect(validateCredentialPayload('scanner_secret', {}).valid).toBe(false);
    });

    it('parses scanner_secret from both structured JSON and legacy plain string', () => {
      expect(
        parseScannerSecretPayload(
          JSON.stringify({ apiToken: 'dojo-123', SONAR_TOKEN: 'sq-456' }),
        ),
      ).toEqual({
        apiToken: 'dojo-123',
        SONAR_TOKEN: 'sq-456',
      });

      expect(parseScannerSecretPayload('raw-token-value')).toEqual({
        token: 'raw-token-value',
      });
    });
  });
});

describe('scannerSecretEnv', () => {
  it('uses the keys of a key-value secret and skips empty or non-text values', () => {
    expect(scannerSecretEnv('Sonar', '{"SONAR_TOKEN":"t","EMPTY":"","N":1}')).toEqual({
      SONAR_TOKEN: 't',
    });
  });

  it('derives the key from the name for plain text', () => {
    expect(scannerSecretEnv('my token', ' value ')).toEqual({ MY_TOKEN: 'value' });
    expect(scannerSecretEnv('x', '{broken')).toEqual({ X: '{broken' });
    expect(scannerSecretEnv('x', '  ')).toEqual({});
  });
});
