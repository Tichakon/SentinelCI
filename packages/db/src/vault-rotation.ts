import { decryptSecret, encryptSecret } from './crypto.js';

export interface EncryptedRow {
  id: string;
  encryptedPayload: string;
}

export interface VaultRotationPlan {
  updates: EncryptedRow[];
  /** Rows that already use the new key, e.g. because the script is run a second time. */
  alreadyRotated: number;
}

function tryDecrypt(payload: string, key: string): string | null {
  try {
    return decryptSecret(payload, key);
  } catch {
    return null;
  }
}

/**
 * Re-encrypts every row with `newKey`. All or nothing: throws when any row can be read with
 * neither key, so a wrong old key can never leave the vault half converted.
 */
export function planVaultRotation(
  rows: readonly EncryptedRow[],
  oldKey: string,
  newKey: string,
): VaultRotationPlan {
  if (oldKey.toLowerCase() === newKey.toLowerCase()) {
    throw new Error('The old and new vault keys must be different');
  }
  const plan: VaultRotationPlan = { updates: [], alreadyRotated: 0 };
  const unreadable: string[] = [];
  for (const row of rows) {
    const plaintext = tryDecrypt(row.encryptedPayload, oldKey);
    if (plaintext !== null) {
      plan.updates.push({ id: row.id, encryptedPayload: encryptSecret(plaintext, newKey) });
    } else if (tryDecrypt(row.encryptedPayload, newKey) !== null) {
      plan.alreadyRotated += 1;
    } else {
      unreadable.push(row.id);
    }
  }
  if (unreadable.length > 0) {
    throw new Error(
      `Nothing was changed: neither key can read credential(s) ${unreadable.join(', ')}. ` +
        'Check the old key, or delete those credentials first.',
    );
  }
  return plan;
}
