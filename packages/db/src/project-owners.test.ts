import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Database } from './client.js';
import { backfillProjectOwners } from './project-owners.js';
import { projectGroups, projectMembers, projects, users } from './schema.js';
import { createTestDb } from './testing.js';

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await createTestDb());
}, 30_000);
afterAll(() => close());

it('records creators as owners once, keeps their group and never restores a removed owner', async () => {
  const [a, b] = await db
    .insert(users)
    .values([{ email: 'a@example.com', passwordHash: 'x' }, { email: 'b@example.com', passwordHash: 'x' }])
    .returning();
  const [group] = await db.insert(projectGroups).values({ name: 'g', createdBy: a!.id }).returning();
  const [p] = await db
    .insert(projects)
    .values([
      { name: 'p', repoUrl: 'https://example.com/p', createdBy: a!.id, groupId: group!.id },
      { name: 'orphan', repoUrl: 'https://example.com/o', createdBy: null },
    ])
    .returning();

  await backfillProjectOwners(db);
  const rows = await db.select().from(projectMembers);
  expect(rows).toMatchObject([{ projectId: p!.id, userId: a!.id, role: 'owner', groupId: group!.id }]);

  await db.update(projectMembers).set({ userId: b!.id }).where(eq(projectMembers.projectId, p!.id));
  await backfillProjectOwners(db);
  expect((await db.select().from(projectMembers)).map((m) => m.userId)).toEqual([b!.id]);
});

it('keeps projects when the creator is deleted', async () => {
  await db.delete(users).where(eq(users.email, 'a@example.com'));
  const [p] = await db.select().from(projects).where(eq(projects.name, 'p'));
  expect(p!.createdBy).toBeNull();
  expect(await db.select().from(projectMembers)).toHaveLength(1);
});
