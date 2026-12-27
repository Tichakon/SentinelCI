/**
 * Run once after upgrading to per-project scanner secrets (issue 036), right after
 * `drizzle-kit push`: see "อัปเดต" in docs/DEPLOYMENT.md. Safe to run again.
 */
import { createDb } from '@scanner/db';
import { bindExistingSecrets } from '../services/bind-existing-secrets.js';

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not set');
  }
  const { db, pool } = createDb(databaseUrl);
  try {
    const { status, bound } = await bindExistingSecrets(db);
    console.log(
      status === 'done'
        ? `Done: ${bound} secret(s) bound to existing projects.`
        : 'Skipped: projects already have secrets selected.',
    );
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(`Failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
