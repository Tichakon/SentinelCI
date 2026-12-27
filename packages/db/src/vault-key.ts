export const DEFAULT_DEV_VAULT_KEY =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const HEX_KEY_REGEX = /^[0-9a-fA-F]{64}$/;

function assertValidHexKey(value: string, envName: string): string {
  if (!HEX_KEY_REGEX.test(value)) {
    throw new Error(
      `${envName} must be 64 hex characters (32 bytes). Generate one with: openssl rand -hex 32`,
    );
  }
  return value;
}

/** Local throwaway setups only: lets the services start with the secrets published in this repo. */
export function allowsInsecureDefaults(env: Record<string, string | undefined>): boolean {
  return env.ALLOW_INSECURE_DEFAULTS?.trim().toLowerCase() === 'true';
}

function rejectPublishedKey(
  key: string,
  env: Record<string, string | undefined>,
): string {
  if (key.toLowerCase() === DEFAULT_DEV_VAULT_KEY && !allowsInsecureDefaults(env)) {
    throw new Error(
      'VAULT_MASTER_KEY is not set or still uses the published default, so anyone could decrypt ' +
        'the stored credentials. New install: generate one with "openssl rand -hex 32". Existing ' +
        'install: do not just replace it, follow "Changing VAULT_MASTER_KEY" in docs/DEPLOYMENT.md.',
    );
  }
  return key;
}

/**
 * Single source of truth for the Credentials Vault master key.
 * Both `apps/api` and `apps/worker` MUST use this so that secrets encrypted by
 * the API can be decrypted by the Worker. Missing, published or invalid keys fail
 * fast at startup instead of silently skipping credentials.
 */
export function resolveVaultMasterKey(
  env: Record<string, string | undefined>,
): string {
  const fromVault = env.VAULT_MASTER_KEY?.trim();
  if (fromVault) {
    return rejectPublishedKey(assertValidHexKey(fromVault, 'VAULT_MASTER_KEY'), env);
  }
  const fromLegacy = env.MASTER_ENCRYPTION_KEY?.trim();
  if (fromLegacy) {
    return rejectPublishedKey(assertValidHexKey(fromLegacy, 'MASTER_ENCRYPTION_KEY'), env);
  }
  return rejectPublishedKey(DEFAULT_DEV_VAULT_KEY, env);
}
