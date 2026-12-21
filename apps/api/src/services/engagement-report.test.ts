import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  extractEngagementId,
  fetchDefectDojoEngagementData,
  renderEngagementReportCsv,
  renderEngagementReportHtml,
  renderEngagementReportPdf,
  type EngagementReportData,
} from './engagement-report.js';

function makeSampleReportData(
  overrides: Partial<EngagementReportData> = {},
): EngagementReportData {
  return {
    engagementId: 42,
    engagementName: 'CI/CD - main',
    productName: 'demo-app',
    branch: 'main',
    repoUrl: 'https://github.com/org/demo-app',
    generatedAt: '2026-12-11T04:30:00.000Z',
    activeOnly: true,
    tests: [
      { id: 101, title: 'Semgrep Scan', testTypeName: 'Semgrep JSON Report' },
      { id: 102, title: 'Trivy Scan', testTypeName: 'Trivy Scan' },
    ],
    findings: [
      {
        id: 1,
        title: 'SQL Injection <script>alert(1)</script>',
        severity: 'Critical',
        active: true,
        verified: true,
        isMitigated: false,
        falsePositive: false,
        filePath: 'src/db.ts',
        line: 88,
        cwe: 89,
        description: 'Unsanitized input in query <b>bad</b>.',
        mitigation: 'Use parameterized queries.',
        testId: 101,
        toolName: 'Semgrep JSON Report',
      },
      {
        id: 2,
        title: 'Outdated lodash dependency',
        severity: 'High',
        active: true,
        verified: false,
        isMitigated: false,
        falsePositive: false,
        filePath: 'package-lock.json',
        line: null,
        cwe: null,
        description: 'Prototype pollution in lodash.',
        mitigation: 'Upgrade lodash to >= 4.17.21.',
        testId: 102,
        toolName: 'Trivy Scan',
      },
    ],
    ...overrides,
  };
}

describe('extractEngagementId', () => {
  it('extracts numeric engagement ID from standard DefectDojo URLs', () => {
    expect(extractEngagementId('http://localhost:8081/engagement/42')).toBe(42);
    expect(extractEngagementId('https://dojo.example.com/engagement/123/')).toBe(123);
    expect(extractEngagementId('http://defectdojo-nginx:8080/engagement/7?tab=tests')).toBe(7);
  });

  it('returns null for missing or invalid URLs', () => {
    expect(extractEngagementId(null)).toBeNull();
    expect(extractEngagementId(undefined)).toBeNull();
    expect(extractEngagementId('')).toBeNull();
    expect(extractEngagementId('http://localhost:8081/product/10')).toBeNull();
    expect(extractEngagementId('not-a-url')).toBeNull();
  });
});

describe('renderEngagementReportHtml', () => {
  it('renders standalone HTML with summary counts and escapes XSS payloads', () => {
    const html = renderEngagementReportHtml(makeSampleReportData());

    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('CI/CD - main');
    expect(html).toContain('demo-app');
    expect(html).toContain('CWE-89');
    expect(html).toContain('src/db.ts:88');
    // Must escape raw HTML/script tags
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<b>bad</b>');
    expect(html).toContain('&lt;b&gt;bad&lt;/b&gt;');
  });

  it('handles empty findings gracefully', () => {
    const html = renderEngagementReportHtml(
      makeSampleReportData({ findings: [] }),
    );
    expect(html).toContain('No findings matched');
  });
});

describe('renderEngagementReportPdf', () => {
  it('generates a valid PDF buffer starting with %PDF-', async () => {
    const buffer = await renderEngagementReportPdf(makeSampleReportData());
    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(500);
    expect(buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('generates a valid PDF buffer when findings are empty', async () => {
    const buffer = await renderEngagementReportPdf(
      makeSampleReportData({ findings: [] }),
    );
    expect(buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });
});

describe('renderEngagementReportCsv', () => {
  it('starts with UTF-8 BOM and uses CRLF line endings with the expected header', () => {
    const csv = renderEngagementReportCsv(makeSampleReportData());
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const lines = csv.slice(1).split('\r\n');
    expect(lines[0]).toBe(
      'Severity,Title,Status,Active,Verified,Mitigated,False Positive,File,Line,CWE,Tool,Description,Mitigation,Finding ID,Test ID',
    );
    // header + 2 findings; the trailing CRLF leaves one empty last item
    expect(lines.filter(Boolean)).toHaveLength(3);
    expect(lines[lines.length - 1]).toBe('');
  });

  it('quotes fields containing commas, quotes, and newlines (RFC 4180)', () => {
    const csv = renderEngagementReportCsv(
      makeSampleReportData({
        findings: [
          {
            ...makeSampleReportData().findings[0],
            title: 'Path, "quoted"',
            description: 'line1\nline2',
          },
        ],
      }),
    );
    expect(csv).toContain('"Path, ""quoted"""');
    expect(csv).toContain('"line1\nline2"');
  });

  it('neutralizes spreadsheet formula injection in cells starting with = + - @', () => {
    const csv = renderEngagementReportCsv(
      makeSampleReportData({
        findings: [
          {
            ...makeSampleReportData().findings[0],
            title: '=HYPERLINK("http://evil.example","click")',
            description: '@SUM(A1:A9)',
            mitigation: '+cmd|',
          },
        ],
      }),
    );
    expect(csv).toContain(`"'=HYPERLINK(""http://evil.example"",""click"")"`);
    expect(csv).toContain(`'@SUM(A1:A9)`);
    expect(csv).toContain(`'+cmd|`);
    expect(csv).not.toMatch(/(^|,)=HYPERLINK/m);
  });

  it('keeps Thai text intact and renders booleans and empty optional fields', () => {
    const csv = renderEngagementReportCsv(
      makeSampleReportData({
        findings: [
          {
            ...makeSampleReportData().findings[1],
            title: '???????????????????',
            filePath: null,
            line: null,
            cwe: null,
          },
        ],
      }),
    );
    expect(csv).toContain('???????????????????');
    expect(csv).toContain('High,???????????????????,Active,true,false,false,false,,,,Trivy Scan');
  });

  it('returns only the header row when there are no findings', () => {
    const csv = renderEngagementReportCsv(makeSampleReportData({ findings: [] }));
    const lines = csv.slice(1).split('\r\n').filter(Boolean);
    expect(lines).toHaveLength(1);
    expect(lines[0].startsWith('Severity,Title')).toBe(true);
  });
});

describe('fetchDefectDojoEngagementData — tests pagination', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('paginates /api/v2/tests/ beyond 100 tests and resolves tool names from later pages', async () => {
    const page1Tests = Array.from({ length: 100 }, (_, i) => ({
      id: i + 1,
      title: `Test ${i + 1}`,
      test_type_name: 'Semgrep JSON Report',
    }));
    const page2Tests = [
      { id: 101, title: 'Trivy Late Test', test_type_name: 'Trivy Scan' },
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/v2/engagements/42/')) {
        return new Response(JSON.stringify({ id: 42, name: 'CI', product: 1 }), { status: 200 });
      }
      if (url.includes('/api/v2/products/1/')) {
        return new Response(JSON.stringify({ id: 1, name: 'demo' }), { status: 200 });
      }
      if (url.includes('/api/v2/tests/')) {
        if (url.includes('offset=100')) {
          return new Response(
            JSON.stringify({ count: 101, next: null, results: page2Tests }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            count: 101,
            next: 'http://dojo.local/api/v2/tests/?engagement=42&limit=100&offset=100',
            results: page1Tests,
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v2/findings/')) {
        return new Response(
          JSON.stringify({
            count: 1,
            next: null,
            results: [
              {
                id: 500,
                title: 'CVE-2026-0001',
                severity: 'High',
                active: true,
                test: 101,
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('Not found', { status: 404 });
    });

    const data = await fetchDefectDojoEngagementData(
      { url: 'http://dojo.local', apiToken: 'tok' },
      42,
    );

    expect(data.tests).toHaveLength(101);
    expect(data.findings).toHaveLength(1);
    expect(data.findings[0]?.toolName).toBe('Trivy Scan');
  });
});
