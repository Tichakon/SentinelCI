import { projects, users, type Database } from '@scanner/db';
import { createTestDb } from '@scanner/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resolveRetryIdentity, resolveScanIdentity } from './scan-identity.js';

const REPO = 'https://github.com/org/mimi';
const OTHER = 'https://gitlab.com/team/mimi';
let db: Database;
let close: () => Promise<void>;
let userId: string;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
}, 30_000);
afterAll(() => close());
beforeEach(async () => {
  await db.delete(projects);
  await db.delete(users);
  const [row] = await db.insert(users).values({ email: 'a@example.com', passwordHash: 'x' }).returning();
  userId = row!.id;
});

const add = async (values: Partial<typeof projects.$inferInsert>) => {
  const [row] = await db
    .insert(projects)
    .values({ name: 'mimi', repoUrl: REPO, createdBy: userId, ...values })
    .returning();
  return row!.id;
};
const stored = { defectdojoProductName: 'mimi (x) #1', sonarProjectSlug: 'mimi-1' };

describe('resolveScanIdentity', () => {
  it('uses the stored values whatever the project or its neighbours are called', async () => {
    const id = await add({ ...stored, name: 'renamed' });
    await add({ name: 'renamed', repoUrl: OTHER });
    expect(await resolveScanIdentity(db, { projectId: id, repoUrl: REPO })).toEqual({
      displayName: 'renamed (github.com/org/mimi)',
      productName: 'mimi (x) #1',
      projectSlug: 'mimi-1',
      engagementTag: 'mimi-1',
      stored: true,
    });
  });

  it('keeps the previous names until identities are assigned', async () => {
    const id = await add({});
    const plain = { displayName: 'mimi', productName: 'mimi', projectSlug: 'mimi', stored: false };
    expect(await resolveScanIdentity(db, { projectId: id, repoUrl: REPO })).toEqual(plain);
    // A project that already has its own identity cannot take the old name, so nothing may move
    const other = await add({ ...stored, repoUrl: OTHER });
    expect(await resolveScanIdentity(db, { projectId: id, repoUrl: REPO })).toMatchObject({
      productName: 'mimi',
      projectSlug: 'mimi',
    });
    await db.update(projects).set({ defectdojoProductName: null, sonarProjectSlug: null });
    expect(await resolveScanIdentity(db, { projectId: other, repoUrl: OTHER })).toMatchObject({
      productName: 'mimi (gitlab.com/team/mimi)',
      projectSlug: 'mimi-gitlab.com-team-mimi',
    });
  });

  it('does not report one repository under the identity of another', async () => {
    const id = await add({ ...stored, repoUrl: OTHER });
    for (const projectId of [id, null]) {
      expect(await resolveScanIdentity(db, { projectId, repoUrl: REPO })).toMatchObject({
        productName: 'github.com/org/mimi',
        projectSlug: 'github.com-org-mimi',
      });
    }
  });
});

describe('resolveRetryIdentity', () => {
  it('prefers the current identity over the name saved in an old manifest', async () => {
    const id = await add(stored);
    expect(await resolveRetryIdentity(db, { projectId: id, repoUrl: REPO }, undefined)).toMatchObject({
      productName: 'mimi (x) #1',
    });
  });

  it('uses the saved identity once the project is gone or has moved to another repository', async () => {
    const saved = { productName: 'mimi (x) #1', engagementTag: 'mimi-1' };
    const moved = await add({ defectdojoProductName: 'new', sonarProjectSlug: 'new', repoUrl: OTHER });
    for (const projectId of [null, moved]) {
      expect(await resolveRetryIdentity(db, { projectId, repoUrl: REPO }, saved)).toEqual(saved);
    }
  });

  it('falls back to the repository when an old manifest has no identity', async () => {
    expect(await resolveRetryIdentity(db, { projectId: null, repoUrl: REPO }, undefined)).toMatchObject({
      productName: 'github.com/org/mimi',
    });
  });
});
