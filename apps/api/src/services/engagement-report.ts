import PDFDocument from 'pdfkit';

export interface DefectDojoApiConfig {
  url: string;
  apiToken: string;
}

export interface EngagementTestItem {
  id: number;
  title: string;
  testTypeName: string;
}

export interface EngagementFindingItem {
  id: number;
  title: string;
  severity: string;
  active: boolean;
  verified: boolean;
  isMitigated: boolean;
  falsePositive: boolean;
  filePath: string | null;
  line: number | null;
  cwe: number | null;
  description: string;
  mitigation: string;
  testId: number;
  toolName: string;
}

export interface EngagementReportData {
  engagementId: number;
  engagementName: string;
  productName: string;
  branch: string;
  repoUrl: string;
  generatedAt: string;
  activeOnly: boolean;
  tests: EngagementTestItem[];
  findings: EngagementFindingItem[];
}

export interface FetchEngagementOptions {
  activeOnly?: boolean;
  branch?: string;
  repoUrl?: string;
  fallbackProductName?: string;
}

const MAX_FINDINGS = 2000;
const PAGE_SIZE = 100;
const SEVERITY_ORDER = ['Critical', 'High', 'Medium', 'Low', 'Info'] as const;

/** API token from a decrypted credential, stored either as plain text or as a JSON object. */
export function extractDojoToken(plaintext: string): string {
  const decrypted = plaintext.trim();
  if (decrypted.startsWith('{')) {
    try {
      const parsed = JSON.parse(decrypted) as Record<string, unknown>;
      const candidate =
        parsed.token ??
        parsed.apiToken ??
        parsed.api_token ??
        parsed.DEFECTDOJO_API_TOKEN ??
        parsed.pat ??
        parsed.password ??
        parsed.secret;
      if (typeof candidate === 'string' && candidate.trim()) {
        return candidate.trim();
      }
    } catch {
      // Keep raw string if not valid JSON
    }
  }
  return decrypted;
}

export function extractEngagementId(url: string | null | undefined): number | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const match = parsed.pathname.match(/\/engagement\/(\d+)\/?$/);
    if (!match) return null;
    const id = Number(match[1]);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

function normalizeSeverity(raw: unknown): string {
  const value = String(raw ?? 'Info').trim().toLowerCase();
  if (value === 'critical') return 'Critical';
  if (value === 'high') return 'High';
  if (value === 'medium') return 'Medium';
  if (value === 'low') return 'Low';
  return 'Info';
}

function severityRank(severity: string): number {
  const idx = SEVERITY_ORDER.indexOf(normalizeSeverity(severity) as (typeof SEVERITY_ORDER)[number]);
  return idx === -1 ? SEVERITY_ORDER.length : idx;
}

function countBySeverity(findings: EngagementFindingItem[]): Record<string, number> {
  const counts: Record<string, number> = {
    Critical: 0,
    High: 0,
    Medium: 0,
    Low: 0,
    Info: 0,
  };
  for (const f of findings) {
    const sev = normalizeSeverity(f.severity);
    counts[sev] = (counts[sev] ?? 0) + 1;
  }
  return counts;
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function truncateText(value: string, maxLen: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 1)}…`;
}

async function dojoGetJson<T>(
  baseUrl: string,
  apiToken: string,
  pathAndQuery: string,
): Promise<T> {
  const target = `${baseUrl}${pathAndQuery}`;
  const response = await fetch(target, {
    method: 'GET',
    headers: {
      Authorization: `Token ${apiToken}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(30_000),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(
      `DefectDojo API error (${response.status}) on ${pathAndQuery}: ${text.slice(0, 200)}`,
    );
  }

  return (await response.json()) as T;
}

interface DojoEngagementResponse {
  id: number;
  name?: string;
  product?: number;
  branch_tag?: string;
}

interface DojoProductResponse {
  id: number;
  name?: string;
}

interface DojoPagedResponse<T> {
  count?: number;
  next?: string | null;
  results?: T[];
}

interface DojoTestResponse {
  id: number;
  title?: string | null;
  test_type_name?: string | null;
}

interface DojoFindingResponse {
  id: number;
  title?: string | null;
  severity?: string | null;
  active?: boolean;
  verified?: boolean;
  is_mitigated?: boolean;
  false_p?: boolean;
  file_path?: string | null;
  line?: number | null;
  cwe?: number | null;
  description?: string | null;
  mitigation?: string | null;
  test?: number;
}

export async function fetchDefectDojoEngagementData(
  config: DefectDojoApiConfig,
  engagementId: number,
  options: FetchEngagementOptions = {},
): Promise<EngagementReportData> {
  const baseUrl = config.url.trim().replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error('DefectDojo URL is not configured');
  }
  if (!config.apiToken.trim()) {
    throw new Error('DefectDojo API token is not configured');
  }

  const activeOnly = options.activeOnly ?? true;

  const engagement = await dojoGetJson<DojoEngagementResponse>(
    baseUrl,
    config.apiToken,
    `/api/v2/engagements/${engagementId}/`,
  );

  let productName = options.fallbackProductName?.trim() || 'Unknown Product';
  if (typeof engagement.product === 'number' && engagement.product > 0) {
    try {
      const product = await dojoGetJson<DojoProductResponse>(
        baseUrl,
        config.apiToken,
        `/api/v2/products/${engagement.product}/`,
      );
      if (product.name?.trim()) {
        productName = product.name.trim();
      }
    } catch {
      // Fallback to provided productName if product lookup fails
    }
  }

  const tests: EngagementTestItem[] = [];
  let testOffset = 0;
  const maxTests = 2000;
  while (tests.length < maxTests) {
    const testQuery = new URLSearchParams({
      engagement: String(engagementId),
      limit: String(PAGE_SIZE),
      offset: String(testOffset),
    });
    const testsPage = await dojoGetJson<DojoPagedResponse<DojoTestResponse>>(
      baseUrl,
      config.apiToken,
      `/api/v2/tests/?${testQuery.toString()}`,
    );
    const pageResults = testsPage.results ?? [];
    for (const t of pageResults) {
      if (tests.length >= maxTests) break;
      tests.push({
        id: t.id,
        title: t.title?.trim() || t.test_type_name?.trim() || `Test #${t.id}`,
        testTypeName: t.test_type_name?.trim() || 'Unknown Tool',
      });
    }
    if (!testsPage.next || pageResults.length < PAGE_SIZE) {
      break;
    }
    testOffset += PAGE_SIZE;
  }
  const testMap = new Map<number, EngagementTestItem>(tests.map((t) => [t.id, t]));

  const findings: EngagementFindingItem[] = [];
  let offset = 0;
  while (findings.length < MAX_FINDINGS) {
    const query = new URLSearchParams({
      test__engagement: String(engagementId),
      limit: String(PAGE_SIZE),
      offset: String(offset),
    });
    if (activeOnly) {
      query.set('active', 'true');
    }

    const page = await dojoGetJson<DojoPagedResponse<DojoFindingResponse>>(
      baseUrl,
      config.apiToken,
      `/api/v2/findings/?${query.toString()}`,
    );
    const results = page.results ?? [];
    for (const item of results) {
      if (findings.length >= MAX_FINDINGS) break;
      const testId = item.test ?? 0;
      const testInfo = testMap.get(testId);
      findings.push({
        id: item.id,
        title: item.title?.trim() || `Finding #${item.id}`,
        severity: normalizeSeverity(item.severity),
        active: Boolean(item.active),
        verified: Boolean(item.verified),
        isMitigated: Boolean(item.is_mitigated),
        falsePositive: Boolean(item.false_p),
        filePath: item.file_path?.trim() || null,
        line: typeof item.line === 'number' ? item.line : null,
        cwe: typeof item.cwe === 'number' && item.cwe > 0 ? item.cwe : null,
        description: item.description?.trim() || '',
        mitigation: item.mitigation?.trim() || '',
        testId,
        toolName: testInfo?.testTypeName || 'Unknown Tool',
      });
    }

    if (!page.next || results.length < PAGE_SIZE) {
      break;
    }
    offset += PAGE_SIZE;
  }

  findings.sort((a, b) => {
    const sevDiff = severityRank(a.severity) - severityRank(b.severity);
    if (sevDiff !== 0) return sevDiff;
    return a.id - b.id;
  });

  return {
    engagementId,
    engagementName: engagement.name?.trim() || `Engagement #${engagementId}`,
    productName,
    branch: options.branch?.trim() || engagement.branch_tag?.trim() || 'default',
    repoUrl: options.repoUrl?.trim() || '',
    generatedAt: new Date().toISOString(),
    activeOnly,
    tests,
    findings,
  };
}

function severityCssClass(severity: string): string {
  switch (normalizeSeverity(severity)) {
    case 'Critical':
      return 'sev-critical';
    case 'High':
      return 'sev-high';
    case 'Medium':
      return 'sev-medium';
    case 'Low':
      return 'sev-low';
    default:
      return 'sev-info';
  }
}

function findingStatusLabel(f: EngagementFindingItem): string {
  if (f.falsePositive) return 'False Positive';
  if (f.isMitigated) return 'Mitigated';
  if (f.active && f.verified) return 'Active (Verified)';
  if (f.active) return 'Active';
  return 'Inactive';
}

export function renderEngagementReportHtml(data: EngagementReportData): string {
  const counts = countBySeverity(data.findings);
  const total = data.findings.length;

  const summaryCards = SEVERITY_ORDER.map(
    (sev) => `
      <div class="card ${severityCssClass(sev)}">
        <div class="card-label">${escapeHtml(sev)}</div>
        <div class="card-value">${counts[sev] ?? 0}</div>
      </div>`,
  ).join('');

  const toolsHtml =
    data.tests.length > 0
      ? data.tests
          .map(
            (t) =>
              `<span class="chip">${escapeHtml(t.testTypeName)} (${escapeHtml(t.title)})</span>`,
          )
          .join('')
      : '<span class="muted">No tests recorded</span>';

  const findingsRows =
    data.findings.length === 0
      ? `<tr><td colspan="6" class="empty">No findings matched the selected criteria.</td></tr>`
      : data.findings
          .map((f, idx) => {
            const location = f.filePath
              ? f.line
                ? `${f.filePath}:${f.line}`
                : f.filePath
              : '—';
            const cweLabel = f.cwe ? `CWE-${f.cwe}` : '—';
            const detailsParts: string[] = [];
            if (f.description) {
              detailsParts.push(
                `<div class="detail-block"><strong>Description:</strong> ${escapeHtml(truncateText(f.description, 1200))}</div>`,
              );
            }
            if (f.mitigation) {
              detailsParts.push(
                `<div class="detail-block"><strong>Mitigation:</strong> ${escapeHtml(truncateText(f.mitigation, 800))}</div>`,
              );
            }
            return `
              <tr>
                <td class="num">${idx + 1}</td>
                <td><span class="badge ${severityCssClass(f.severity)}">${escapeHtml(f.severity)}</span></td>
                <td>
                  <div class="finding-title">${escapeHtml(f.title)}</div>
                  ${detailsParts.join('')}
                </td>
                <td class="mono">${escapeHtml(location)}</td>
                <td>${escapeHtml(cweLabel)}</td>
                <td>
                  <div>${escapeHtml(f.toolName)}</div>
                  <div class="muted">${escapeHtml(findingStatusLabel(f))}</div>
                </td>
              </tr>`;
          })
          .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Security Engagement Report — ${escapeHtml(data.productName)} (${escapeHtml(data.engagementName)})</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      color: #0f172a;
      background: #f8fafc;
      line-height: 1.5;
    }
    .container {
      max-width: 1120px;
      margin: 0 auto;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      padding: 28px;
      box-shadow: 0 1px 3px rgba(15, 23, 42, 0.06);
    }
    header {
      border-bottom: 1px solid #e2e8f0;
      padding-bottom: 16px;
      margin-bottom: 20px;
    }
    h1 { margin: 0 0 6px; font-size: 22px; color: #0f172a; }
    h2 { margin: 24px 0 12px; font-size: 16px; color: #1e293b; }
    .meta {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 8px 16px;
      font-size: 13px;
      color: #475569;
      margin-top: 10px;
    }
    .meta strong { color: #0f172a; }
    .cards {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
      gap: 12px;
      margin: 16px 0 20px;
    }
    .card {
      border-radius: 10px;
      padding: 12px 14px;
      border: 1px solid #e2e8f0;
      background: #f8fafc;
    }
    .card-label { font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
    .card-value { font-size: 26px; font-weight: 700; margin-top: 4px; }
    .sev-critical { background: #fef2f2; border-color: #fecaca; color: #b91c1c; }
    .sev-high { background: #fff7ed; border-color: #fed7aa; color: #c2410c; }
    .sev-medium { background: #fffbeb; border-color: #fde68a; color: #b45309; }
    .sev-low { background: #f0f9ff; border-color: #bae6fd; color: #0369a1; }
    .sev-info { background: #f1f5f9; border-color: #cbd5e1; color: #475569; }
    .chips { display: flex; flex-wrap: wrap; gap: 8px; }
    .chip {
      display: inline-block;
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 12px;
      background: #f1f5f9;
      border: 1px solid #cbd5e1;
      color: #334155;
    }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td {
      text-align: left;
      vertical-align: top;
      padding: 10px 12px;
      border-bottom: 1px solid #e2e8f0;
    }
    th { background: #f8fafc; color: #334155; font-weight: 600; white-space: nowrap; }
    .num { color: #64748b; width: 36px; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; word-break: break-all; }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      border: 1px solid transparent;
      white-space: nowrap;
    }
    .finding-title { font-weight: 600; color: #0f172a; margin-bottom: 4px; }
    .detail-block { font-size: 12px; color: #475569; margin-top: 4px; white-space: pre-wrap; word-break: break-word; }
    .muted { color: #64748b; font-size: 12px; }
    .empty { text-align: center; padding: 28px; color: #64748b; }
    footer { margin-top: 24px; padding-top: 12px; border-top: 1px solid #e2e8f0; font-size: 12px; color: #64748b; }
    @media print {
      body { background: #ffffff; padding: 0; }
      .container { border: none; box-shadow: none; padding: 0; }
    }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <h1>Security Engagement Report</h1>
      <div class="muted">Generated by SentinelCI from DefectDojo Engagement #${escapeHtml(data.engagementId)}</div>
      <div class="meta">
        <div><strong>Product:</strong> ${escapeHtml(data.productName)}</div>
        <div><strong>Engagement:</strong> ${escapeHtml(data.engagementName)}</div>
        <div><strong>Branch:</strong> ${escapeHtml(data.branch)}</div>
        <div><strong>Filter:</strong> ${data.activeOnly ? 'Active findings only' : 'All findings'}</div>
        <div><strong>Total Findings:</strong> ${total}</div>
        <div><strong>Generated At:</strong> ${escapeHtml(data.generatedAt)}</div>
        ${data.repoUrl ? `<div><strong>Repository:</strong> ${escapeHtml(data.repoUrl)}</div>` : ''}
      </div>
    </header>

    <section>
      <h2>Executive Summary</h2>
      <div class="cards">${summaryCards}</div>
    </section>

    <section>
      <h2>Scanners / Tests (${data.tests.length})</h2>
      <div class="chips">${toolsHtml}</div>
    </section>

    <section>
      <h2>Findings (${total})</h2>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Severity</th>
              <th>Finding &amp; Details</th>
              <th>Location</th>
              <th>CWE</th>
              <th>Tool / Status</th>
            </tr>
          </thead>
          <tbody>
            ${findingsRows}
          </tbody>
        </table>
      </div>
    </section>

    <footer>
      SentinelCI Engagement Report &bull; Product: ${escapeHtml(data.productName)} &bull; Engagement: ${escapeHtml(data.engagementName)}
    </footer>
  </div>
</body>
</html>`;
}

export async function renderEngagementReportPdf(
  data: EngagementReportData,
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 44,
      info: {
        Title: `Security Engagement Report - ${data.productName} (${data.engagementName})`,
        Author: 'SentinelCI',
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const counts = countBySeverity(data.findings);

    // Header
    doc
      .font('Helvetica-Bold')
      .fontSize(18)
      .fillColor('#0f172a')
      .text('Security Engagement Report');
    doc
      .font('Helvetica')
      .fontSize(9)
      .fillColor('#64748b')
      .text(`Generated by SentinelCI from DefectDojo Engagement #${data.engagementId}`);

    doc.moveDown(0.8);

    // Metadata
    doc.fontSize(10).fillColor('#0f172a');
    const metaLines: Array<[string, string]> = [
      ['Product', data.productName],
      ['Engagement', data.engagementName],
      ['Branch', data.branch],
      ['Filter', data.activeOnly ? 'Active findings only' : 'All findings'],
      ['Total Findings', String(data.findings.length)],
      ['Generated At', data.generatedAt],
    ];
    if (data.repoUrl) {
      metaLines.push(['Repository', data.repoUrl]);
    }
    for (const [label, value] of metaLines) {
      doc.font('Helvetica-Bold').text(`${label}: `, { continued: true });
      doc.font('Helvetica').text(value);
    }

    doc.moveDown(0.8);

    // Executive Summary
    doc
      .font('Helvetica-Bold')
      .fontSize(13)
      .fillColor('#1e293b')
      .text('Executive Summary');
    doc.moveDown(0.3);

    const summaryLine = SEVERITY_ORDER.map((sev) => `${sev}: ${counts[sev] ?? 0}`).join('   |   ');
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#0f172a').text(summaryLine);

    if (data.tests.length > 0) {
      doc.moveDown(0.5);
      doc
        .font('Helvetica-Bold')
        .fontSize(10)
        .fillColor('#334155')
        .text('Scanners / Tests: ', { continued: true });
      doc
        .font('Helvetica')
        .fillColor('#475569')
        .text(data.tests.map((t) => t.testTypeName).join(', '));
    }

    doc.moveDown(0.8);
    doc
      .moveTo(doc.page.margins.left, doc.y)
      .lineTo(doc.page.width - doc.page.margins.right, doc.y)
      .strokeColor('#cbd5e1')
      .stroke();
    doc.moveDown(0.8);

    // Findings
    doc
      .font('Helvetica-Bold')
      .fontSize(13)
      .fillColor('#1e293b')
      .text(`Findings (${data.findings.length})`);
    doc.moveDown(0.4);

    if (data.findings.length === 0) {
      doc
        .font('Helvetica')
        .fontSize(10)
        .fillColor('#64748b')
        .text('No findings matched the selected criteria.');
    } else {
      for (let i = 0; i < data.findings.length; i++) {
        const f = data.findings[i];
        if (doc.y > doc.page.height - 130) {
          doc.addPage();
        }

        doc
          .font('Helvetica-Bold')
          .fontSize(10.5)
          .fillColor('#0f172a')
          .text(`${i + 1}. [${f.severity.toUpperCase()}] ${f.title}`);

        const location = f.filePath
          ? f.line
            ? `${f.filePath}:${f.line}`
            : f.filePath
          : 'N/A';
        const cwe = f.cwe ? `CWE-${f.cwe}` : 'N/A';
        doc
          .font('Helvetica')
          .fontSize(9)
          .fillColor('#475569')
          .text(
            `Tool: ${f.toolName}  |  Status: ${findingStatusLabel(f)}  |  Location: ${location}  |  CWE: ${cwe}`,
          );

        if (f.description) {
          doc
            .font('Helvetica')
            .fontSize(9)
            .fillColor('#334155')
            .text(`Description: ${truncateText(f.description.replace(/\s+/g, ' '), 400)}`);
        }
        if (f.mitigation) {
          doc
            .font('Helvetica')
            .fontSize(9)
            .fillColor('#334155')
            .text(`Mitigation: ${truncateText(f.mitigation.replace(/\s+/g, ' '), 300)}`);
        }

        doc.moveDown(0.5);
      }
    }

    doc.end();
  });
}

const CSV_HEADERS = [
  'Severity',
  'Title',
  'Status',
  'Active',
  'Verified',
  'Mitigated',
  'False Positive',
  'File',
  'Line',
  'CWE',
  'Tool',
  'Description',
  'Mitigation',
  'Finding ID',
  'Test ID',
] as const;

const CSV_FORMULA_PREFIX = /^[=+\-@\t\r]/;

/**
 * Neutralizes spreadsheet formula injection (CSV injection). Values beginning with
 * = + - @ TAB or CR are prefixed with a single quote so Excel/Sheets treat them as text.
 */
function neutralizeCsvFormula(value: string): string {
  return CSV_FORMULA_PREFIX.test(value) ? `'${value}` : value;
}

function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = neutralizeCsvFormula(raw);
  if (/[",\r\n]/.test(safe) || safe !== raw) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function renderEngagementReportCsv(data: EngagementReportData): string {
  const rows: string[] = [CSV_HEADERS.join(',')];

  for (const f of data.findings) {
    const cells: unknown[] = [
      normalizeSeverity(f.severity),
      f.title,
      findingStatusLabel(f),
      f.active,
      f.verified,
      f.isMitigated,
      f.falsePositive,
      f.filePath ?? '',
      f.line ?? '',
      f.cwe ? `CWE-${f.cwe}` : '',
      f.toolName,
      f.description,
      f.mitigation,
      f.id,
      f.testId,
    ];
    rows.push(cells.map(escapeCsvCell).join(','));
  }

  // UTF-8 BOM so Excel detects Thai text correctly; CRLF per RFC 4180.
  return `\uFEFF${rows.join('\r\n')}\r\n`;
}
