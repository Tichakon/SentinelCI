/**
 * Run once after upgrading to stored DefectDojo/SonarQube names (issue 046), right after
 * `drizzle-kit push`: see "อัปเดต" in docs/DEPLOYMENT.md. Safe to run again.
 *
 *   (no option)           show the plan, change nothing
 *   --apply               save it
 *   --keep=<project id>   this project keeps a name it shares with others; may be repeated
 *
 * Reads DefectDojo, never writes to it or to SonarQube, and never prints the API token.
 */
import { eq } from 'drizzle-orm';
import { createDb, credentials, decryptSecret, resolveVaultMasterKey, systemPolicies } from '@scanner/db';
import {
  applyIdentityPlan,
  createEngagementLookup,
  planExternalIdentities,
  type EngagementLookup,
  type PlannedName,
} from '../services/assign-external-identity.js';
import { extractDojoToken } from '../services/engagement-report.js';

type Db = ReturnType<typeof createDb>['db'];

async function connect(db: Db): Promise<{ lookup: EngagementLookup; defaultProductName?: string }> {
  const [policy] = await db.select().from(systemPolicies).where(eq(systemPolicies.key, 'default')).limit(1);
  const config = policy?.defectdojoConfig;
  const url = config?.url?.trim() || process.env.DEFECTDOJO_URL?.trim();
  let apiToken = process.env.DEFECTDOJO_API_TOKEN?.trim();
  if (config?.credentialId) {
    const [cred] = await db.select().from(credentials).where(eq(credentials.id, config.credentialId)).limit(1);
    if (cred) {
      apiToken = extractDojoToken(decryptSecret(cred.encryptedPayload, resolveVaultMasterKey(process.env)));
    }
  }
  return {
    defaultProductName: config?.productName,
    lookup:
      url && apiToken
        ? createEngagementLookup({ url, apiToken })
        : async () => {
            throw new Error('Scans were sent to DefectDojo, but its URL or API token is not configured now');
          },
  };
}

function describe(system: string, name: PlannedName): string[] {
  const line = name.kept
    ? `  ${system}: keeps "${name.previous}"`
    : `  ${system}: NEW NAME, leaves "${name.previous}"`;
  return [
    line + (name.sharedWith.length > 0 ? ` (shared with ${name.sharedWith.join(', ')})` : ''),
    ...(name.abandoned.length > 0 ? [`    older names left as they are: ${name.abandoned.join(', ')}`] : []),
  ];
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const unknown = args.find((a) => a !== '--apply' && a !== '--dry-run' && !a.startsWith('--keep='));
  if (unknown || (args.includes('--apply') && args.includes('--dry-run'))) {
    throw new Error(unknown ? `Unknown option ${unknown}` : 'Use either --apply or --dry-run');
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not set');
  }
  const { db, pool } = createDb(databaseUrl);
  try {
    const plan = await planExternalIdentities(db, {
      ...(await connect(db)),
      keep: args.filter((a) => a.startsWith('--keep=')).map((a) => a.slice('--keep='.length)),
    });
    for (const entry of plan) {
      console.log(`${entry.projectName} — ${entry.repoUrl} [${entry.projectId}]`);
      console.log([...describe('DefectDojo', entry.product), ...describe('SonarQube', entry.slug)].join('\n'));
    }
    if (plan.length === 0) {
      console.log('Nothing to do: every project already has its names.');
    } else if (args.includes('--apply')) {
      console.log(`Done: saved names for ${await applyIdentityPlan(db, plan)} project(s).`);
    } else {
      console.log(`Dry run: ${plan.length} project(s) would be updated. Add --apply to save.`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(`Failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
