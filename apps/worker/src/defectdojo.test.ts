import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  importToDefectDojo,
  resolveDefectDojoEngagementName,
  resolveDefectDojoPublicBaseUrl,
  resolveDefectDojoTarget,
} from './defectdojo.js';

describe('resolveDefectDojoTarget', () => {
  const a = { productName: 'mimi (a) #1', engagementTag: 'mimi-1' };
  const b = { productName: 'mimi (b) #2', engagementTag: 'mimi-2' };

  it('gives each project its own product', () => {
    expect(resolveDefectDojoTarget('', a, 'main')).toEqual({
      productName: 'mimi (a) #1',
      engagementName: 'CI/CD - main',
    });
    expect(resolveDefectDojoTarget(' ', b, 'main').productName).toBe('mimi (b) #2');
  });

  it('separates projects by engagement when an admin sends all of them to one product', () => {
    expect(resolveDefectDojoTarget('Shared', a, 'main')).toEqual({
      productName: 'Shared',
      engagementName: 'CI/CD - main [mimi-1]',
    });
    expect(resolveDefectDojoTarget('Shared', b, 'main').engagementName).toBe('CI/CD - main [mimi-2]');
  });

  it('keeps the previous engagement name for a project without a stored identity', () => {
    expect(resolveDefectDojoTarget('Shared', { productName: 'mimi' }, 'main').engagementName).toBe('CI/CD - main');
  });
});

describe('resolveDefectDojoPublicBaseUrl', () => {
  it('rewrites internal docker service hosts to publicBaseUrl', () => {
    expect(
      resolveDefectDojoPublicBaseUrl(
        'http://defectdojo-nginx:8080',
        'http://localhost:8081',
      ),
    ).toBe('http://localhost:8081');

    expect(
      resolveDefectDojoPublicBaseUrl(
        'http://defectdojo:8080/',
        'http://localhost:8081/',
      ),
    ).toBe('http://localhost:8081');
  });

  it('keeps external DefectDojo URLs untouched', () => {
    expect(
      resolveDefectDojoPublicBaseUrl(
        'https://dojo.company.com/',
        'http://localhost:8081',
      ),
    ).toBe('https://dojo.company.com');
  });
});

describe('resolveDefectDojoEngagementName', () => {
  it('uses branch-based CI/CD engagement name so engagements do not grow per scan', () => {
    expect(resolveDefectDojoEngagementName('main')).toBe('CI/CD - main');
    expect(resolveDefectDojoEngagementName(' feature/login ')).toBe('CI/CD - feature/login');
    expect(resolveDefectDojoEngagementName(undefined)).toBe('CI/CD - default');
  });
});

describe('importToDefectDojo', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('sends product_type_name, the project identity as product_name, auto_create_context and returns public engagement URL', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dojo-test-'));
    const reportPath = join(dir, 'semgrep.json');
    await writeFile(reportPath, JSON.stringify({ results: [] }), 'utf8');

    let capturedFormData: FormData | undefined;
    let capturedUrl = '';

    globalThis.fetch = vi.fn(async (input, init) => {
      capturedUrl = String(input);
      capturedFormData = init?.body as FormData;
      return new Response(JSON.stringify({ engagement_id: 42 }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      const result = await importToDefectDojo(
        {
          url: 'http://defectdojo-nginx:8080',
          publicUrl: 'http://localhost:8081',
          apiToken: 'test-token',
        },
        {
          repoUrl: 'https://github.com/acme/web-portal.git',
          identity: { productName: 'Web Portal', engagementTag: 'web-portal-1' },
          scanId: 'scan-123',
          filePath: reportPath,
          scanType: 'Semgrep JSON Report',
          tool: 'Semgrep',
          branch: 'main',
          commitSha: 'abc1234',
        },
      );

      expect(capturedUrl).toBe('http://defectdojo-nginx:8080/api/v2/reimport-scan/');
      expect(capturedFormData?.get('product_type_name')).toBe('SentinelCI');
      expect(capturedFormData?.get('product_name')).toBe('Web Portal');
      expect(capturedFormData?.get('engagement_name')).toBe('CI/CD - main');
      expect(capturedFormData?.get('test_title')).toBe('Semgrep');
      expect(capturedFormData?.get('build_id')).toBe('scan-123');
      expect(capturedFormData?.get('close_old_findings')).toBe('true');
      expect(capturedFormData?.get('auto_create_context')).toBe('true');
      expect(result.engagementUrl).toBe('http://localhost:8081/engagement/42');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
