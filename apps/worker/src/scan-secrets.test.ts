import {
  credentials,
  credentialShares,
  encryptSecret,
  projectMembers,
  projects,
  projectScannerSecrets,
  users,
  type CredentialType,
  type Database,
} from '@scanner/db';
import { createTestDb } from '@scanner/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeScanSecrets, resolveScanSecrets } from './scan-secrets.js';

const KEY = 'ab'.repeat(32);
let db: Database;
let close: () => Promise<void>;
let userA: string;
let userB: string;
let projectA: string;
let projectB: string;
let clock = 0;

async function addUser(email: string) {
  const [row] = await db.insert(users).values({ email, passwordHash: 'x' }).returning();
  return row!.id;
}

async function addProject(createdBy: string, name = 'p') {
  const [row] = await db
    .insert(projects)
    .values({ name, repoUrl: `https://example.com/${name}`, createdBy })
    .returning();
  await db.insert(projectMembers).values({ projectId: row!.id, userId: createdBy, role: 'owner' });
  return row!.id;
}

async function addCredential(
  createdBy: string | null,
  payload: unknown,
  { type = 'scanner_secret' as CredentialType, name = 'secret' } = {},
) {
  const plain = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const [row] = await db
    .insert(credentials)
    .values({
      name,
      type,
      encryptedPayload: encryptSecret(plain, KEY),
      createdBy,
      createdAt: new Date(1_700_000_000_000 + clock++ * 1000),
    })
    .returning();
  return row!.id;
}

const bind = (projectId: string, ...ids: string[]) =>
  db.insert(projectScannerSecrets).values(ids.map((credentialId) => ({ projectId, credentialId })));
const share = (credentialId: string, userId: string) =>
  db.insert(credentialShares).values({ credentialId, userId });
const resolve = (scope: Partial<Parameters<typeof resolveScanSecrets>[1]>) =>
  resolveScanSecrets(db, { vaultMasterKey: KEY, ...scope });

describe('resolveScanSecrets', () => {
  beforeAll(async () => {
    ({ db, close } = await createTestDb());
  }, 30_000);
  afterAll(() => close());
  beforeEach(async () => {
    await db.delete(credentials);
    await db.delete(users);
    userA = await addUser('a@example.com');
    userB = await addUser('b@example.com');
    projectA = await addProject(userA);
    projectB = await addProject(userB);
  });
  afterEach(() => vi.restoreAllMocks());

  it('injects only the secrets bound to the scanned project', async () => {
    const bound = await addCredential(userA, { SONAR_TOKEN: 'bound' });
    await addCredential(userA, { OTHER_TOKEN: 'not-bound' });
    const elsewhere = await addCredential(userA, { ELSEWHERE: 'other-project' });
    await bind(projectA, bound);
    await bind(await addProject(userA, 'second'), elsewhere);

    const res = await resolve({ scanOwnerId: userA, projectId: projectA });
    expect(res.scannerEnv).toEqual({ SONAR_TOKEN: 'bound' });
    expect(res.secretsToMask).toEqual(['bound']);
    expect(res.injected).toEqual([{ name: 'secret', keys: ['SONAR_TOKEN'] }]);
  });

  it.each([null, undefined, ''])('injects nothing without an owner or a project (%s)', async (none) => {
    await bind(projectA, await addCredential(userA, { T: 'v' }));
    expect((await resolve({ scanOwnerId: none, projectId: projectA })).scannerEnv).toEqual({});
    expect((await resolve({ scanOwnerId: userA, projectId: none })).scannerEnv).toEqual({});
  });

  it("does not use another user's project or an unshared secret bound to it", async () => {
    const secretA = await addCredential(userA, { T: 'of-a' });
    await bind(projectA, secretA);
    await bind(projectB, secretA);
    expect((await resolve({ scanOwnerId: userB, projectId: projectA })).scannerEnv).toEqual({});
    expect((await resolve({ scanOwnerId: userB, projectId: projectB })).scannerEnv).toEqual({});
  });

  it('gives each scan only the secrets of the person who started it, if they may still scan', async () => {
    await bind(projectA, await addCredential(userA, { A: 'of-a' }), await addCredential(userB, { B: 'of-b' }));
    const run = async (scanOwnerId: string) =>
      (await resolve({ scanOwnerId, projectId: projectA })).scannerEnv;
    const setRole = (role: 'editor' | 'viewer') =>
      db.update(projectMembers).set({ role }).where(eq(projectMembers.userId, userB));
    await db.insert(projectMembers).values({ projectId: projectA, userId: userB, role: 'editor' });
    expect(await run(userA)).toEqual({ A: 'of-a' });
    expect(await run(userB)).toEqual({ B: 'of-b' });

    await setRole('viewer');
    expect(await run(userB)).toEqual({});
    await setRole('editor');
    await db.delete(projectMembers).where(eq(projectMembers.userId, userB));
    expect(await run(userB)).toEqual({});

    await db.update(users).set({ role: 'admin' }).where(eq(users.id, userB));
    expect(await run(userB)).toEqual({ B: 'of-b' });
  });

  it('injects a shared secret only while it is shared with the scan owner and has an owner', async () => {
    const secretA = await addCredential(userA, { T: 'of-a' });
    await bind(projectB, secretA);
    await share(secretA, userB);
    const run = () => resolve({ scanOwnerId: userB, projectId: projectB });
    expect((await run()).scannerEnv).toEqual({ T: 'of-a' });

    await db.delete(credentialShares);
    expect((await run()).scannerEnv).toEqual({});

    await share(secretA, userB);
    await db.delete(users).where(eq(users.id, userA));
    expect((await run()).scannerEnv).toEqual({});
  });

  it('never injects the DefectDojo integration credential, but still masks its token', async () => {
    const dojo = await addCredential(userA, { apiToken: 'dojo-api-token' });
    await bind(projectA, dojo);
    const res = await resolve({ scanOwnerId: userA, projectId: projectA, dojoCredentialId: dojo });
    expect(res.scannerEnv).toEqual({});
    expect(res.secretsToMask).toEqual(['dojo-api-token']);
  });

  it('uses only the git credential selected for the scan', async () => {
    const pat = await addCredential(userA, { token: 'git-a' }, { type: 'git_pat' });
    const other = await addCredential(userA, { token: 'git-b' }, { type: 'git_pat' });
    await bind(projectA, other);
    const res = await resolve({ scanOwnerId: userA, projectId: projectA, scanCredentialId: pat });
    expect(res.gitCreds).toMatchObject({ type: 'git_pat', token: 'git-a' });
    expect(res.scannerEnv).toEqual({});
    expect(res.secretsToMask).toEqual(['git-a']);
  });

  it('does not inject a scanner secret passed as the scan credential', async () => {
    const secret = await addCredential(userA, { T: 'v' });
    const res = await resolve({ scanOwnerId: userA, projectId: projectA, scanCredentialId: secret });
    expect(res.scannerEnv).toEqual({});
  });

  it('lets the newest secret win a duplicate key, warns by name and masks both', async () => {
    const newest = { name: 'new sonar' };
    const first = await addCredential(userA, { T: 'old-value' }, { name: 'old sonar' });
    const second = await addCredential(userA, { T: 'new-value' }, newest);
    await bind(projectA, second, first);
    const res = await resolve({ scanOwnerId: userA, projectId: projectA });
    expect(res.scannerEnv).toEqual({ T: 'new-value' });
    expect(res.secretsToMask).toEqual(['old-value', 'new-value']);
    expect(res.warnings).toHaveLength(1);
    expect(res.warnings[0]).toMatch(/T.*old sonar.*new sonar/);
    expect(describeScanSecrets(res)).toBe(
      `[scanner secrets] old sonar (T); new sonar (T)\n[scanner secrets] WARNING: ${res.warnings[0]}\n`,
    );
    expect(describeScanSecrets(res)).not.toMatch(/old-value|new-value/);
  });

  it('says so when the project has no secret, and masks a value used as a name', async () => {
    const none = await resolve({ scanOwnerId: userA, projectId: projectA });
    expect(describeScanSecrets(none)).toBe('[scanner secrets] none selected for this project\n');
    await bind(projectA, await addCredential(userA, { T: 'pasted-token' }, { name: 'pasted-token' }));
    const res = await resolve({ scanOwnerId: userA, projectId: projectA });
    expect(describeScanSecrets(res)).toBe('[scanner secrets] [MASKED] (T)\n');
  });

  it('skips undecryptable credentials without logging the secret', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const bad = await addCredential(userA, 'zzz');
    await db.update(credentials).set({ encryptedPayload: 'broken' }).where(eq(credentials.id, bad));
    await bind(projectA, bad, await addCredential(userA, { T: 'v' }));
    const res = await resolve({ scanOwnerId: userA, projectId: projectA });
    expect(res.scannerEnv).toEqual({ T: 'v' });
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0])).not.toContain('broken');
  });
});
