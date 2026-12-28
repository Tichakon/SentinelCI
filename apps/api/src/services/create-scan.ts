import { eq } from 'drizzle-orm';
import { credentials, scans, type Database } from '@scanner/db';
import { canAccessOwnedResource, type JwtUserPayload } from '../routes/auth.js';

type NewScan = Omit<
  typeof scans.$inferInsert,
  'id' | 'status' | 'notifyPending' | 'createdBy' | 'createdAt'
> & {
  /** Decides which secrets the worker injects, so it must be someone allowed to start this scan. */
  createdBy: string;
};

/** The only place that adds scans, so manual and scheduled ones behave the same. */
export async function insertScan(db: Pick<Database, 'insert'>, values: NewScan) {
  const [created] = await db
    .insert(scans)
    .values({ ...values, status: 'queued', notifyPending: true })
    .returning();
  return created!;
}

/** The worker clones with the credential stored on the scan without asking again: check it first. */
export async function canUseCredential(
  db: Pick<Database, 'select'>,
  credentialId: string,
  user: JwtUserPayload,
): Promise<boolean> {
  const [row] = await db
    .select({ createdBy: credentials.createdBy })
    .from(credentials)
    .where(eq(credentials.id, credentialId))
    .limit(1);
  return Boolean(row) && canAccessOwnedResource(row!.createdBy, user);
}
