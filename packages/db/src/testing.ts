/** Test helper: an in-memory Postgres with the current schema, so foreign keys behave for real. */
import { PGlite } from '@electric-sql/pglite';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { drizzle } from 'drizzle-orm/pglite';
import type { Database } from './client.js';
import * as schema from './schema.js';

export async function createTestDb(): Promise<{ db: Database; close: () => Promise<void> }> {
  const client = new PGlite();
  const statements = await generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema));
  await client.exec(statements.join('\n'));
  return {
    db: drizzle(client, { schema }) as unknown as Database,
    close: () => client.close(),
  };
}
