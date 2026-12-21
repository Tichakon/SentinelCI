import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import type { Database } from '@scanner/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerScanArtifactRoutes } from './scan-artifacts.js';

const SCAN_ID = '11111111-2222-4333-8444-555555555555';
const OWNER_ID = '00000000-0000-4000-8000-000000000001';
const OTHER_USER_ID = '00000000-0000-4000-8000-000000000002';
const ADMIN_ID = '00000000-0000-4000-8000-000000000099';
const HTML_BODY = '<html><body><h1>Trivy</h1></body></html>';

let root: string;
let previousArtifactsDir: string | undefined;
let token: string;
let otherToken: string;
let adminToken: string;

function fakeDb(existingScanId: string | null, ownerId: string | null = OWNER_ID): Database {
  // Only the `scans` existence & ownership lookup is used by the artifact routes.
  return {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () =>
            existingScanId ? [{ id: existingScanId, createdBy: ownerId }] : [],
        }),
      }),
    }),
  } as unknown as Database;
}

async function buildApp(
  existingScanId: string | null = SCAN_ID,
  ownerId: string | null = OWNER_ID,
): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(jwt, { secret: 'test-secret-for-artifacts' });
  await registerScanArtifactRoutes(app, fakeDb(existingScanId, ownerId));
  await app.ready();
  return app;
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'artifact-routes-'));
  previousArtifactsDir = process.env.ARTIFACTS_DIR;
  process.env.ARTIFACTS_DIR = root;

  const scanDir = join(root, SCAN_ID);
  await mkdir(join(scanDir, 'reports'), { recursive: true });
  await mkdir(join(scanDir, 'logs'), { recursive: true });
  await writeFile(join(scanDir, 'reports', 'trivy-report.json'), '{"ok":true}', 'utf8');
  await writeFile(join(scanDir, 'reports', 'trivy-report.html'), HTML_BODY, 'utf8');
  await writeFile(join(scanDir, 'logs', 'trivy-fs.log'), 'secret log', 'utf8');
  await writeFile(join(scanDir, 'dojo-manifest.json'), '{"items":[]}', 'utf8');

  const probe = await buildApp();
  token = probe.jwt.sign({
    id: OWNER_ID,
    email: 'tester@example.com',
    role: 'member',
  });
  otherToken = probe.jwt.sign({
    id: OTHER_USER_ID,
    email: 'other@example.com',
    role: 'member',
  });
  adminToken = probe.jwt.sign({
    id: ADMIN_ID,
    email: 'admin@example.com',
    role: 'admin',
  });
  await probe.close();
});

afterAll(async () => {
  if (previousArtifactsDir === undefined) {
    delete process.env.ARTIFACTS_DIR;
  } else {
    process.env.ARTIFACTS_DIR = previousArtifactsDir;
  }
  await rm(root, { recursive: true, force: true });
});

describe('GET /api/scans/:id/artifacts', () => {
  it('requires authentication', async () => {
    const app = await buildApp();
    const res = await app.inject({ method: 'GET', url: `/api/scans/${SCAN_ID}/artifacts` });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it('returns 404 when the scan does not exist', async () => {
    const app = await buildApp(null);
    const res = await app.inject({
      method: 'GET',
      url: `/api/scans/${SCAN_ID}/artifacts`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it('returns 400 for a malformed scan ID', async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: 'GET',
      url: '/api/scans/not-a-uuid/artifacts',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('lists report artifacts without logs or the internal manifest', async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: 'GET',
      url: `/api/scans/${SCAN_ID}/artifacts`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { artifacts: Array<{ path: string; previewable: boolean }> };
    expect(body.artifacts.map((a) => a.path)).toEqual([
      'reports/trivy-report.html',
      'reports/trivy-report.json',
    ]);
    expect(body.artifacts.find((a) => a.path.endsWith('.html'))?.previewable).toBe(true);
    await app.close();
  });
});

describe('GET /api/scans/:id/artifacts/file', () => {
  it('requires authentication', async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: 'GET',
      url: `/api/scans/${SCAN_ID}/artifacts/file?path=reports/trivy-report.json`,
    });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it('downloads a file as an attachment with nosniff', async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: 'GET',
      url: `/api/scans/${SCAN_ID}/artifacts/file?path=reports/trivy-report.json&mode=download`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('{"ok":true}');
    expect(res.headers['content-disposition']).toMatch(/^attachment;/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBeUndefined();
    await app.close();
  });

  it('defaults to download mode when mode is omitted', async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: 'GET',
      url: `/api/scans/${SCAN_ID}/artifacts/file?path=reports/trivy-report.json`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/^attachment;/);
    await app.close();
  });

  it('previews html inside a strict sandbox CSP', async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: 'GET',
      url: `/api/scans/${SCAN_ID}/artifacts/file?path=reports/trivy-report.html&mode=preview`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe(HTML_BODY);
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(res.headers['content-security-policy']).toContain('sandbox');
    expect(res.headers['content-security-policy']).not.toContain('allow-scripts');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    await app.close();
  });

  it('rejects preview for non-html files', async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: 'GET',
      url: `/api/scans/${SCAN_ID}/artifacts/file?path=reports/trivy-report.json&mode=preview`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it.each([
    ['../../../etc/passwd'],
    ['reports/../../secret.txt'],
    ['%2e%2e%2fsecret.txt'],
    ['C:%5CWindows%5Cwin.ini'],
  ])('blocks path traversal for %s', async (path) => {
    const app = await buildApp();
    const res = await app.inject({
      method: 'GET',
      url: `/api/scans/${SCAN_ID}/artifacts/file?path=${path}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect([400, 404]).toContain(res.statusCode);
    expect(res.body).not.toContain('secret');
    await app.close();
  });

  it('hides log files and the internal manifest', async () => {
    const app = await buildApp();
    for (const path of ['logs/trivy-fs.log', 'dojo-manifest.json']) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/scans/${SCAN_ID}/artifacts/file?path=${encodeURIComponent(path)}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(404);
      expect(res.body).not.toContain('secret log');
    }
    await app.close();
  });

  it('returns 404 for a missing file', async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: 'GET',
      url: `/api/scans/${SCAN_ID}/artifacts/file?path=reports/missing.json`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it('returns 400 when the path query is missing', async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: 'GET',
      url: `/api/scans/${SCAN_ID}/artifacts/file`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it('blocks another member from listing or downloading artifacts, while allowing admin', async () => {
    const app = await buildApp();
    const listCross = await app.inject({
      method: 'GET',
      url: `/api/scans/${SCAN_ID}/artifacts`,
      headers: { authorization: `Bearer ${otherToken}` },
    });
    expect([403, 404]).toContain(listCross.statusCode);

    const fileCross = await app.inject({
      method: 'GET',
      url: `/api/scans/${SCAN_ID}/artifacts/file?path=reports/trivy-report.json`,
      headers: { authorization: `Bearer ${otherToken}` },
    });
    expect([403, 404]).toContain(fileCross.statusCode);
    expect(fileCross.body).not.toContain('"ok":true');

    const adminFile = await app.inject({
      method: 'GET',
      url: `/api/scans/${SCAN_ID}/artifacts/file?path=reports/trivy-report.json`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(adminFile.statusCode).toBe(200);
    await app.close();
  });
});
