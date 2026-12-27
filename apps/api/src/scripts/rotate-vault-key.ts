/**
 * Re-encrypts every stored credential after VAULT_MASTER_KEY changed. Stop api and worker and
 * back up the database first: see "Changing VAULT_MASTER_KEY" in docs/DEPLOYMENT.md.
 *
 *   VAULT_MASTER_KEY      the new key (from .env)
 *   OLD_VAULT_MASTER_KEY  the previous key, or pass --from-default if it was never set
 *
 * Never prints keys or decrypted values.
 */
import {
  createDb,
  credentials,
  DEFAULT_DEV_VAULT_KEY,
  planVaultRotation,
  resolveVaultMasterKey,
} from '@scanner/db';
import { eq } from 'drizzle-orm';

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not set');
  }
  const newKey = resolveVaultMasterKey({ VAULT_MASTER_KEY: process.env.VAULT_MASTER_KEY });
  const oldKey = process.argv.includes('--from-default')
    ? DEFAULT_DEV_VAULT_KEY
    : process.env.OLD_VAULT_MASTER_KEY?.trim();
  if (!oldKey || !/^[0-9a-f]{64}$/i.test(oldKey)) {
    throw new Error('Set OLD_VAULT_MASTER_KEY to the previous 64-character key, or use --from-default');
  }

  const { db, pool } = createDb(databaseUrl);
  try {
    const plan = await db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: credentials.id, encryptedPayload: credentials.encryptedPayload })
        .from(credentials)
        .for('update');
      const result = planVaultRotation(rows, oldKey, newKey);
      for (const row of result.updates) {
        await tx
          .update(credentials)
          .set({ encryptedPayload: row.encryptedPayload })
          .where(eq(credentials.id, row.id));
      }
      return result;
    });
    console.log(
      `Done: ${plan.updates.length} credential(s) re-encrypted, ${plan.alreadyRotated} already used the new key.`,
    );
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(`Failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
