import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import { scans, templates, users, type Database } from '@scanner/db';
import { createTestDb } from '@scanner/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueService } from '../services/queue.js';
import { registerScanRoutes } from './scans.js';

const YAML = 'stages: [test]\nj:\n  stage: test\n  image: alpine:3\n  script: [echo hi]\n';
let db: Database;
let close: () => Promise<void>;
let app: FastifyInstance;
let member: string;
let other: string;
const enqueueScan = vi.fn(async () => undefined);

async function addUser(email: string) {
  const [row] = await db.insert(users).values({ email, passwordHash: 'x', role: 'member' }).returning();
  return app.jwt.sign({ id: row!.id, email, role: 'member' });
}
const post = (payload: object) =>
  app.inject({
    method: 'POST',
    url: '/api/scans',
    headers: { authorization: `Bearer ${member}` },
    payload: { repoUrl: 'https://github.com/acme/app', branch: 'main', ...payload },
  });

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  app = Fastify();
  await app.register(jwt, { secret: 'test-secret-for-yaml-override' });
  await registerScanRoutes(app, db, { enqueueScan } as unknown as QueueService);
  await app.ready();
}, 30_000);
afterAll(async () => {
  await app.close();
  await close();
});
beforeEach(async () => {
  enqueueScan.mockClear();
  await db.delete(scans);
  await db.delete(templates);
  await db.delete(users);
  member = await addUser('member@example.com');
  other = await addUser('other@example.com');
});

describe('POST /api/scans with yamlOverride', () => {
  it('lets a member scan with their own YAML without creating a shared template', async () => {
    const [template] = await db
      .insert(templates)
      .values({ folderPath: '/', name: 'base.yml', yamlContent: 'base' })
      .returning();
    const res = await post({ yamlOverride: YAML, templateId: template!.id });
    expect(res.statusCode).toBe(201);
    expect(res.json().scan).toMatchObject({ yamlOverride: YAML, templateId: template!.id });
    expect(enqueueScan).toHaveBeenCalledOnce();
    expect(await db.select().from(templates)).toHaveLength(1);

    const read = (token: string) =>
      app.inject({
        method: 'GET',
        url: `/api/scans/${res.json().scan.id}`,
        headers: { authorization: `Bearer ${token}` },
      });
    expect((await read(member)).json().scan.yamlOverride).toBe(YAML);
    expect((await read(other)).statusCode).toBe(404);
  });

  it('leaves the override empty when none is sent', async () => {
    expect((await post({})).json().scan.yamlOverride).toBeNull();
  });

  it.each(['', '  \n ', 'a'.repeat(200_001)])('rejects an empty or oversized override', async (yaml) => {
    expect((await post({ yamlOverride: yaml })).statusCode).toBe(400);
    expect(await db.select().from(scans)).toEqual([]);
    expect(enqueueScan).not.toHaveBeenCalled();
  });
});
