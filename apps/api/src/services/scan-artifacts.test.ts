import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildArtifactResponseHeaders,
  isPreviewableArtifact,
  listScanArtifacts,
  normalizeArtifactRelativePath,
  resolveScanArtifactFile,
} from './scan-artifacts.js';

const SCAN_ID = '11111111-2222-4333-8444-555555555555';

let root: string;
let scanDir: string;

/** Windows needs Developer Mode or admin rights to create symlinks (EPERM otherwise). */
async function canCreateSymlinks(): Promise<boolean> {
  const probeDir = await mkdtemp(join(tmpdir(), 'symlink-probe-'));
  try {
    const target = join(probeDir, 'target.txt');
    await writeFile(target, 'x', 'utf8');
    await symlink(target, join(probeDir, 'link.txt'));
    return true;
  } catch {
    return false;
  } finally {
    await rm(probeDir, { recursive: true, force: true });
  }
}

const symlinksSupported = await canCreateSymlinks();

async function writeArtifact(relativePath: string, content = 'x'): Promise<void> {
  const full = join(scanDir, ...relativePath.split('/'));
  await mkdir(join(full, '..'), { recursive: true });
  await writeFile(full, content, 'utf8');
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'scan-artifacts-'));
  scanDir = join(root, SCAN_ID);
  await mkdir(join(scanDir, 'logs'), { recursive: true });
  await writeFile(join(scanDir, 'logs', 'trivy-fs.log'), 'log', 'utf8');
  await writeFile(join(scanDir, 'dojo-manifest.json'), '{}', 'utf8');
  await writeArtifact('reports/trivy-report.json', '{"Results":[]}');
  await writeArtifact('reports/nested/semgrep.sarif', '{"runs":[]}');
  await writeArtifact('reports/report.html', '<html><body>ok</body></html>');
  await writeArtifact('reports/notes.txt', 'hello');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('listScanArtifacts', () => {
  it('hides in-flight atomic temp files written by the worker', async () => {
    await writeArtifact('reports/.sentinelci-tmp-12345.json', '{"partial":');

    const items = await listScanArtifacts(root, SCAN_ID);
    expect(items.some((item) => item.name.startsWith('.sentinelci-tmp-'))).toBe(false);

    const resolved = await resolveScanArtifactFile(
      root,
      SCAN_ID,
      'reports/.sentinelci-tmp-12345.json',
    );
    expect(resolved).toEqual({ ok: false, status: 404, error: 'Artifact not found' });
  });

  it('lists report files with metadata and skips logs and internal manifest', async () => {
    const items = await listScanArtifacts(root, SCAN_ID);

    expect(items.map((i) => i.path)).toEqual([
      'reports/nested/semgrep.sarif',
      'reports/notes.txt',
      'reports/report.html',
      'reports/trivy-report.json',
    ]);

    const html = items.find((i) => i.path === 'reports/report.html');
    expect(html).toMatchObject({
      name: 'report.html',
      previewable: true,
      contentType: 'text/html; charset=utf-8',
      sizeBytes: Buffer.byteLength('<html><body>ok</body></html>'),
    });

    const json = items.find((i) => i.name === 'trivy-report.json');
    expect(json).toMatchObject({ previewable: false, contentType: 'application/json; charset=utf-8' });
  });

  it('returns an empty list when the scan artifacts directory does not exist', async () => {
    expect(await listScanArtifacts(root, '99999999-9999-4999-8999-999999999999')).toEqual([]);
  });

  it('rejects scan IDs that could escape the artifacts root', async () => {
    expect(await listScanArtifacts(root, '../etc')).toEqual([]);
  });

  it.skipIf(!symlinksSupported)('does not list symlinks that point outside the scan directory', async () => {
    const outside = join(root, 'outside-secret.txt');
    await writeFile(outside, 'secret', 'utf8');
    await symlink(outside, join(scanDir, 'reports', 'leak.txt'));

    const items = await listScanArtifacts(root, SCAN_ID);
    expect(items.some((i) => i.name === 'leak.txt')).toBe(false);
  });
});

describe('normalizeArtifactRelativePath', () => {
  it.each([
    '',
    '../secret',
    'reports/../../secret',
    '/etc/passwd',
    '\\windows\\system32',
    'C:\\Windows\\win.ini',
    'reports\\..\\..\\secret',
    'reports/bad\0name.json',
    'reports/',
    'reports//x.json',
  ])('rejects unsafe path %j', (raw) => {
    expect(normalizeArtifactRelativePath(raw)).toBeNull();
  });

  it('normalizes Windows separators to forward slashes', () => {
    expect(normalizeArtifactRelativePath('reports\\nested\\a.json')).toBe('reports/nested/a.json');
  });
});

describe('resolveScanArtifactFile', () => {
  it('resolves a valid report file', async () => {
    const result = await resolveScanArtifactFile(root, SCAN_ID, 'reports/trivy-report.json');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.relativePath).toBe('reports/trivy-report.json');
      expect(result.absolutePath.endsWith('trivy-report.json')).toBe(true);
    }
  });

  it.each([
    ['../outside.txt', 400],
    ['/etc/passwd', 400],
    ['reports\\..\\..\\x', 400],
    ['C:\\Windows\\win.ini', 400],
  ])('rejects traversal path %s with %i', async (raw, status) => {
    const result = await resolveScanArtifactFile(root, SCAN_ID, raw);
    expect(result).toMatchObject({ ok: false, status });
  });

  it('hides logs/ and the internal dojo manifest', async () => {
    expect(await resolveScanArtifactFile(root, SCAN_ID, 'logs/trivy-fs.log')).toMatchObject({
      ok: false,
      status: 404,
    });
    // Windows file systems are case-insensitive: the exclusion must not be case-sensitive
    expect(await resolveScanArtifactFile(root, SCAN_ID, 'LOGS/trivy-fs.log')).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(await resolveScanArtifactFile(root, SCAN_ID, 'dojo-manifest.json')).toMatchObject({
      ok: false,
      status: 404,
    });
  });

  it('returns 404 for missing files and directories', async () => {
    expect(await resolveScanArtifactFile(root, SCAN_ID, 'reports/missing.json')).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(await resolveScanArtifactFile(root, SCAN_ID, 'reports/nested')).toMatchObject({
      ok: false,
      status: 404,
    });
  });

  it.skipIf(!symlinksSupported)('blocks a symlink that points outside the scan directory', async () => {
    const outside = join(root, 'outside-secret.txt');
    await writeFile(outside, 'secret', 'utf8');
    await symlink(outside, join(scanDir, 'reports', 'leak.txt'));

    const result = await resolveScanArtifactFile(root, SCAN_ID, 'reports/leak.txt');
    expect(result).toMatchObject({ ok: false, status: 400 });
  });

  it.skipIf(!symlinksSupported)('blocks a symlink inside the scan directory that points into logs/', async () => {
    await symlink(join(scanDir, 'logs', 'trivy-fs.log'), join(scanDir, 'reports', 'alias.log'));

    const result = await resolveScanArtifactFile(root, SCAN_ID, 'reports/alias.log');
    expect(result).toMatchObject({ ok: false, status: 404 });
  });
});

describe('isPreviewableArtifact', () => {
  it('allows only html and htm for preview', () => {
    expect(isPreviewableArtifact('report.html')).toBe(true);
    expect(isPreviewableArtifact('REPORT.HTM')).toBe(true);
    expect(isPreviewableArtifact('report.json')).toBe(false);
    expect(isPreviewableArtifact('report.html.json')).toBe(false);
  });
});

describe('buildArtifactResponseHeaders', () => {
  it('download mode forces attachment and disables sniffing', () => {
    const headers = buildArtifactResponseHeaders('trivy-report.json', 'download');
    expect(headers['Content-Disposition']).toBe(
      "attachment; filename=\"trivy-report.json\"; filename*=UTF-8''trivy-report.json",
    );
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Content-Security-Policy']).toBeUndefined();
  });

  it('preview mode sandboxes html with a strict CSP and no-store caching', () => {
    const headers = buildArtifactResponseHeaders('report.html', 'preview');
    expect(headers['Content-Security-Policy']).toContain('sandbox');
    expect(headers['Content-Security-Policy']).not.toContain('allow-scripts');
    expect(headers['Content-Security-Policy']).not.toContain('allow-same-origin');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Cache-Control']).toBe('no-store');
    expect(headers['Content-Type']).toBe('text/html; charset=utf-8');
  });

  it('encodes non-ASCII and quote characters in the download filename', () => {
    const headers = buildArtifactResponseHeaders('รายงาน "scan".json', 'download');
    expect(headers['Content-Disposition']).toContain("filename*=UTF-8''");
    expect(headers['Content-Disposition']).not.toMatch(/filename="[^"]*"[^"]*"/);
  });
});
