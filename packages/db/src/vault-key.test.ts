import { describe, expect, it } from 'vitest';
import { DEFAULT_DEV_VAULT_KEY, resolveVaultMasterKey } from './vault-key.js';

const VAULT_KEY = 'a'.repeat(64);
const LEGACY_KEY = 'b'.repeat(64);

describe('resolveVaultMasterKey', () => {
  it('prefers VAULT_MASTER_KEY over MASTER_ENCRYPTION_KEY', () => {
    expect(
      resolveVaultMasterKey({ VAULT_MASTER_KEY: VAULT_KEY, MASTER_ENCRYPTION_KEY: LEGACY_KEY }),
    ).toBe(VAULT_KEY);
  });

  it('falls back to MASTER_ENCRYPTION_KEY when VAULT_MASTER_KEY is missing or empty', () => {
    expect(resolveVaultMasterKey({ MASTER_ENCRYPTION_KEY: LEGACY_KEY })).toBe(LEGACY_KEY);
    expect(
      resolveVaultMasterKey({ VAULT_MASTER_KEY: '', MASTER_ENCRYPTION_KEY: LEGACY_KEY }),
    ).toBe(LEGACY_KEY);
  });

  it.each([
    ['unset', {}],
    ['empty', { VAULT_MASTER_KEY: ' ' }],
    ['the published default', { VAULT_MASTER_KEY: DEFAULT_DEV_VAULT_KEY }],
    ['the published default in upper case', { VAULT_MASTER_KEY: DEFAULT_DEV_VAULT_KEY.toUpperCase() }],
    ['the published default as legacy key', { MASTER_ENCRYPTION_KEY: DEFAULT_DEV_VAULT_KEY }],
  ])('refuses to start when the key is %s', (_name, env) => {
    expect(() => resolveVaultMasterKey(env)).toThrow(/VAULT_MASTER_KEY/);
    expect(() => resolveVaultMasterKey({ ...env, ALLOW_INSECURE_DEFAULTS: 'false' })).toThrow();
  });

  it('allows the published default only with ALLOW_INSECURE_DEFAULTS=true', () => {
    expect(resolveVaultMasterKey({ ALLOW_INSECURE_DEFAULTS: 'true' })).toBe(DEFAULT_DEV_VAULT_KEY);
  });

  it('rejects malformed keys without printing them', () => {
    const bad = 'not-a-valid-key-32-chars-long!';
    for (const name of ['VAULT_MASTER_KEY', 'MASTER_ENCRYPTION_KEY']) {
      let message = '';
      try {
        resolveVaultMasterKey({ [name]: bad, ALLOW_INSECURE_DEFAULTS: 'true' });
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toMatch(new RegExp(`${name} must be 64 hex characters`));
      expect(message).not.toContain(bad);
    }
  });
});
