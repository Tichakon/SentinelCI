import { projects, scans, users, type Database } from '@scanner/db';
import { createTestDb } from '@scanner/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyIdentityPlan,
  createEngagementLookup,
  planExternalIdentities,
  slugFromSonarUrl,
  type EngagementLookup,
} from './assign-external-identity.js';

let db: Database;
let close: () => Promise<void>;
let userId: string;
let clock = 0;
const engagements = new Map<number, { name: string; productName: string }>();
const lookup: EngagementLookup = async (id) => engagements.get(id) ?? null;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
}, 30_000);
afterAll(() => close());
beforeEach(async () => {
  engagements.clear();
  for (const table of [scans, projects, users]) {
    await db.delete(table);
  }
  const [row] = await db.insert(users).values({ email: 'a@example.com', passwordHash: 'x' }).returning();
  userId = row!.id;
});

const addProject = async (name: string, repo: string, extra: Partial<typeof projects.$inferInsert> = {}) => {
  const [row] = await db
    .insert(projects)
    .values({ name, repoUrl: `https://github.com/${repo}`, createdBy: userId, ...extra })
    .returning();
  return row!.id;
};
/** Each call is a newer completed scan. */
const addScan = (projectId: string, repo: string, extra: Partial<typeof scans.$inferInsert> = {}) =>
  db.insert(scans).values({
    projectId,
    repoUrl: `https://github.com/${repo}`,
    branch: 'main',
    status: 'completed',
    createdAt: new Date(1_700_000_000_000 + clock++ * 1000),
    ...extra,
  });
const sentTo = (id: number, productName: string, branch = 'main') => {
  engagements.set(id, { name: `CI/CD - ${branch}`, productName });
  return { defectdojoEngagementUrl: `http://dojo/engagement/${id}` };
};
const sonar = (key: string) => ({ sonarqubeUrl: `http://sonar/dashboard?id=${key}` });
const run = async (options: { keep?: string[]; defaultProductName?: string } = {}) => {
  const plan = await planExternalIdentities(db, { lookup, ...options });
  await applyIdentityPlan(db, plan);
  return plan;
};
const names = async (id: string) => {
  const [row] = await db.select().from(projects).where(eq(projects.id, id));
  return [row!.defectdojoProductName, row!.sonarProjectSlug];
};

describe('slugFromSonarUrl', () => {
  it.each([
    ['http://s/dashboard?id=mimi-main', 'main', 'mimi'],
    ['http://s/base/dashboard?id=my-app-feature-x-1', 'feature/x-1', 'my-app'],
    ['http://s/dashboard?id=a-fix-y&branch=z', '-fix//y-', 'a'],
    ['http://s/dashboard?id=custom-key', 'main', null],
    ['http://s/dashboard', 'main', null],
    ['nonsense', 'main', null],
  ])('%s on %s: %s', (url, branch, slug) => {
    expect(slugFromSonarUrl(url, branch)).toBe(slug);
  });
});

describe('planning identities for existing projects', () => {
  it('keeps the names a project really used, not the ones its current name suggests', async () => {
    const id = await addProject('renamed', 'o/mimi');
    await addScan(id, 'o/mimi', { ...sentTo(1, 'older'), ...sonar('older-main') });
    // Results are uploaded even when a job fails
    await addScan(id, 'o/mimi', { ...sentTo(2, 'mimi'), ...sonar('mimi-main'), status: 'failed' });
    await addScan(id, 'o/mimi', { status: 'failed' });
    const [entry] = await run();
    expect(await names(id)).toEqual(['mimi', 'mimi']);
    expect(entry!.product).toMatchObject({ kept: true, abandoned: ['older'] });
    expect(entry!.slug.abandoned).toEqual(['older']);
  });

  it('uses the previous naming rule for a project without results', async () => {
    const a = await addProject('api', 'a/api');
    const b = await addProject('api', 'b/api');
    await run();
    expect(await names(a)).toEqual(['api (github.com/a/api)', 'api-github.com-a-api']);
    expect(await names(b)).toEqual(['api (github.com/b/api)', 'api-github.com-b-api']);
  });

  it('leaves a shared name with the latest scanned project and gives the others new ones', async () => {
    const a = await addProject('ระบบจ่ายเงิน', 'o/pay');
    const b = await addProject('ระบบคลังสินค้า', 'o/stock');
    await addScan(b, 'o/stock', sonar('project-main'));
    await addScan(a, 'o/pay', sonar('project-main'));
    const plan = await run();
    expect(await names(a)).toEqual(['ระบบจ่ายเงิน', 'project']);
    const [product, slug] = await names(b);
    expect(product).toBe('ระบบคลังสินค้า');
    expect(slug).toMatch(/^project-[0-9a-f]{8}$/);
    expect(plan.find((e) => e.projectId === b)!.slug).toMatchObject({ kept: false, sharedWith: [a] });
  });

  it('lets the admin choose who keeps a shared name', async () => {
    const a = await addProject('ก', 'o/a');
    const b = await addProject('ข', 'o/b');
    await addScan(b, 'o/b');
    await run({ keep: [a] });
    expect((await names(a))[1]).toBe('project');
    expect((await names(b))[1]).not.toBe('project');
  });

  it('never hands out a name another project already holds', async () => {
    await addProject('other', 'o/x', { defectdojoProductName: 'mimi', sonarProjectSlug: 'mimi' });
    const id = await addProject('mimi', 'o/mimi');
    await addScan(id, 'o/mimi', { ...sentTo(1, 'mimi'), ...sonar('mimi-main') });
    await run({ keep: [id] });
    expect((await names(id))[0]).toMatch(/^mimi \(github\.com\/o\/mimi\) #/);
    expect((await names(id))[1]).toMatch(/^mimi-[0-9a-f]{8}$/);
  });

  it('ignores the shared default product, other repositories and unrelated engagements', async () => {
    const id = await addProject('mimi', 'o/mimi');
    await addScan(id, 'o/mimi', sentTo(1, 'mimi-original'));
    await addScan(id, 'o/mimi', sentTo(2, 'Shared'));
    await addScan(id, 'o/previous-repo', sentTo(3, 'wrong'));
    engagements.set(4, { name: 'Pentest 2025', productName: 'wrong' });
    await addScan(id, 'o/mimi', { defectdojoEngagementUrl: 'http://dojo/engagement/4' });
    await addScan(id, 'o/mimi', { defectdojoEngagementUrl: 'http://dojo/engagement/999' });
    await run({ defaultProductName: 'Shared' });
    expect((await names(id))[0]).toBe('mimi-original');
  });

  it('writes nothing while planning and nothing on a second run', async () => {
    const id = await addProject('mimi', 'o/mimi');
    await planExternalIdentities(db, { lookup });
    expect(await names(id)).toEqual([null, null]);
    await run();
    const before = await names(id);
    expect(await run()).toEqual([]);
    expect(await names(id)).toEqual(before);
  });

  it('stops instead of guessing when DefectDojo cannot be read', async () => {
    const id = await addProject('mimi', 'o/mimi');
    await addScan(id, 'o/mimi', sentTo(1, 'mimi'));
    const broken: EngagementLookup = async () => {
      throw new Error('unreachable');
    };
    await expect(planExternalIdentities(db, { lookup: broken })).rejects.toThrow('unreachable');
    expect(await names(id)).toEqual([null, null]);
  });
});

describe('createEngagementLookup', () => {
  it('only reads, reports a missing engagement as null and never repeats the token in errors', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/engagements/1/')) return Response.json({ name: 'CI/CD - main', product: 7 });
      if (url.endsWith('/products/7/')) return Response.json({ name: 'mimi' });
      if (url.endsWith('/engagements/2/')) return new Response('', { status: 404 });
      return new Response('Token s3cret-token', { status: 403 });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const find = createEngagementLookup({ url: 'http://dojo/', apiToken: 's3cret-token' });
      expect(await find(1)).toEqual({ name: 'CI/CD - main', productName: 'mimi' });
      expect(await find(2)).toBeNull();
      const error = await find(3).catch((err: Error) => err);
      expect(error).toMatchObject({ message: expect.stringContaining('403') });
      expect(String(error)).not.toContain('s3cret-token');
      expect(fetchMock.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
