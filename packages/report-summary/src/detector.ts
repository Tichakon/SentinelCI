import { createHash } from 'node:crypto';
import { parseSarifObject, type SarifLog } from './sarif.js';
import {
  computeSeverityCounts,
  type NormalizedFinding,
  type ParsedReportSummary,
  type Severity,
} from './types.js';

interface SemgrepResultItem {
  check_id?: unknown;
  path?: unknown;
  start?: {
    line?: unknown;
    col?: unknown;
  };
  extra?: {
    message?: unknown;
    severity?: unknown;
    fingerprint?: unknown;
    metadata?: Record<string, unknown>;
  };
}

interface SemgrepReport {
  results?: unknown;
  errors?: unknown;
  paths?: unknown;
  version?: unknown;
}

interface TrivyVulnerability {
  VulnerabilityID?: unknown;
  PkgName?: unknown;
  Title?: unknown;
  Description?: unknown;
  Severity?: unknown;
}

interface TrivyMisconfiguration {
  ID?: unknown;
  Title?: unknown;
  Description?: unknown;
  Message?: unknown;
  Severity?: unknown;
  Status?: unknown;
  CauseMetadata?: {
    StartLine?: unknown;
  };
}

interface TrivySecret {
  RuleID?: unknown;
  Category?: unknown;
  Severity?: unknown;
  Title?: unknown;
  StartLine?: unknown;
  EndLine?: unknown;
  // Intentionally NOT reading Match or Code to prevent secret leakage
}

interface TrivyResult {
  Target?: unknown;
  Vulnerabilities?: unknown;
  Misconfigurations?: unknown;
  Secrets?: unknown;
}

interface TrivyReport {
  SchemaVersion?: unknown;
  ArtifactName?: unknown;
  ArtifactType?: unknown;
  Results?: unknown;
}

interface GitleaksItem {
  RuleID?: unknown;
  Description?: unknown;
  File?: unknown;
  StartLine?: unknown;
  // Intentionally NOT reading Secret or Match to prevent secret leakage
}

interface SonarQubeIssueItem {
  key?: unknown;
  rule?: unknown;
  severity?: unknown;
  component?: unknown;
  line?: unknown;
  message?: unknown;
  type?: unknown;
  status?: unknown;
  issueStatus?: unknown;
  resolution?: unknown;
}

interface SonarQubeHotspotItem {
  key?: unknown;
  component?: unknown;
  line?: unknown;
  message?: unknown;
  vulnerabilityProbability?: unknown;
  securityCategory?: unknown;
  status?: unknown;
  resolution?: unknown;
}

interface SonarQubeIssuesReport {
  projectKey?: unknown;
  issues?: unknown;
  hotspots?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mapSemgrepSeverity(rawSeverity: unknown): Severity {
  if (typeof rawSeverity !== 'string') {
    return 'info';
  }
  switch (rawSeverity.toUpperCase()) {
    case 'CRITICAL':
      return 'critical';
    case 'ERROR':
    case 'HIGH':
      return 'high';
    case 'WARNING':
    case 'MEDIUM':
      return 'medium';
    case 'LOW':
      return 'low';
    case 'INFO':
    default:
      return 'info';
  }
}

function mapTrivySeverity(rawSeverity: unknown): Severity {
  if (typeof rawSeverity !== 'string') {
    return 'info';
  }
  switch (rawSeverity.toUpperCase()) {
    case 'CRITICAL':
      return 'critical';
    case 'HIGH':
      return 'high';
    case 'MEDIUM':
      return 'medium';
    case 'LOW':
      return 'low';
    case 'UNKNOWN':
    case 'INFO':
    default:
      return 'info';
  }
}

function isSarifReport(parsed: Record<string, unknown>): boolean {
  return parsed.version === '2.1.0' && Array.isArray(parsed.runs);
}

function isSemgrepReport(parsed: Record<string, unknown>, fileName?: string): boolean {
  if (!Array.isArray(parsed.results)) {
    return false;
  }
  if (parsed.results.length > 0) {
    return parsed.results.every(
      (item) =>
        isRecord(item) && typeof item.check_id === 'string' && isRecord(item.extra),
    );
  }
  const hasSemgrepMetadata =
    Array.isArray(parsed.errors) &&
    (parsed.paths !== undefined || typeof parsed.version === 'string');
  const fileHint = typeof fileName === 'string' && /semgrep/i.test(fileName);
  return hasSemgrepMetadata || fileHint;
}

function isInvalidSemgrepFingerprint(fp: unknown): boolean {
  if (typeof fp !== 'string') {
    return true;
  }
  const trimmed = fp.trim();
  if (trimmed.length === 0) {
    return true;
  }
  return trimmed.toLowerCase() === 'requires login';
}

function buildSemgrepFingerprint(item: SemgrepResultItem, occurrence: number): string {
  const checkId = typeof item.check_id === 'string' ? item.check_id : '';
  const filePath = typeof item.path === 'string' ? item.path : '';
  const line =
    isRecord(item.start) && typeof item.start.line === 'number' && Number.isFinite(item.start.line)
      ? String(item.start.line)
      : '';
  const col =
    isRecord(item.start) && typeof item.start.col === 'number' && Number.isFinite(item.start.col)
      ? String(item.start.col)
      : '';
  const base = `${checkId}|${filePath}|${line}|${col}`;
  const input = occurrence > 0 ? `${base}|#${occurrence}` : base;
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

function normalizeSemgrepFingerprints(parsed: SemgrepReport): string | undefined {
  if (!Array.isArray(parsed.results) || parsed.results.length === 0) {
    return undefined;
  }
  const results = parsed.results as SemgrepResultItem[];

  // Count non-invalid fingerprints so we can detect collisions across findings.
  const fpCounts = new Map<string, number>();
  for (const item of results) {
    if (!isRecord(item) || !isRecord(item.extra)) {
      continue;
    }
    const fp = item.extra.fingerprint;
    if (!isInvalidSemgrepFingerprint(fp)) {
      const normalizedFp = (fp as string).trim();
      fpCounts.set(normalizedFp, (fpCounts.get(normalizedFp) ?? 0) + 1);
    }
  }

  let modified = false;
  const seenKeys = new Map<string, number>();
  const normalizedResults = results.map((item) => {
    if (!isRecord(item) || !isRecord(item.extra)) {
      return item;
    }
    const fp = item.extra.fingerprint;
    const invalid = isInvalidSemgrepFingerprint(fp);
    const duplicate = !invalid && (fpCounts.get((fp as string).trim()) ?? 0) > 1;
    if (!invalid && !duplicate) {
      return item;
    }

    modified = true;
    const checkId = typeof item.check_id === 'string' ? item.check_id : '';
    const filePath = typeof item.path === 'string' ? item.path : '';
    const line =
      isRecord(item.start) && typeof item.start.line === 'number' && Number.isFinite(item.start.line)
        ? String(item.start.line)
        : '';
    const col =
      isRecord(item.start) && typeof item.start.col === 'number' && Number.isFinite(item.start.col)
        ? String(item.start.col)
        : '';
    const baseKey = `${checkId}|${filePath}|${line}|${col}`;
    const occurrence = seenKeys.get(baseKey) ?? 0;
    seenKeys.set(baseKey, occurrence + 1);

    return {
      ...item,
      extra: {
        ...item.extra,
        fingerprint: buildSemgrepFingerprint(item, occurrence),
      },
    };
  });

  if (!modified) {
    return undefined;
  }

  return JSON.stringify(
    {
      ...parsed,
      results: normalizedResults,
    },
    null,
    2,
  );
}

function parseSemgrepReport(parsed: SemgrepReport): ParsedReportSummary {
  const results = Array.isArray(parsed.results)
    ? (parsed.results as SemgrepResultItem[])
    : [];

  const findings: NormalizedFinding[] = [];

  for (const item of results) {
    if (!isRecord(item) || typeof item.check_id !== 'string' || !isRecord(item.extra)) {
      continue;
    }

    const ruleId = item.check_id;
    const message =
      typeof item.extra.message === 'string' && item.extra.message.trim().length > 0
        ? item.extra.message.trim()
        : undefined;
    const severity = mapSemgrepSeverity(item.extra.severity);

    const finding: NormalizedFinding = {
      tool: 'Semgrep',
      severity,
      title: message ?? ruleId,
      ruleId,
    };

    if (typeof item.path === 'string' && item.path.length > 0) {
      finding.filePath = item.path;
    }
    if (isRecord(item.start) && typeof item.start.line === 'number' && Number.isFinite(item.start.line)) {
      finding.line = item.start.line;
    }
    if (message) {
      finding.description = message;
    }

    findings.push(finding);
  }

  const normalizedJson = normalizeSemgrepFingerprints(parsed);

  return {
    defectDojoScanType: 'Semgrep JSON Report',
    tool: 'Semgrep',
    counts: computeSeverityCounts(findings),
    findings,
    ...(normalizedJson
      ? {
          dojoUploadJson: normalizedJson,
          dojoUploadSuffix: '.dojo-normalized.json',
        }
      : {}),
  };
}

function isTrivyReport(parsed: Record<string, unknown>, fileName?: string): boolean {
  if (Array.isArray(parsed.Results)) {
    if (parsed.Results.length > 0) {
      return parsed.Results.some(
        (res) =>
          isRecord(res) &&
          (typeof res.Target === 'string' ||
            Array.isArray(res.Vulnerabilities) ||
            Array.isArray(res.Misconfigurations) ||
            Array.isArray(res.Secrets)),
      );
    }
    return typeof parsed.SchemaVersion === 'number';
  }
  // Clean Trivy reports may omit `Results` (or set it to null) when nothing was found.
  if (
    (parsed.Results === undefined || parsed.Results === null) &&
    typeof parsed.SchemaVersion === 'number'
  ) {
    const hasTrivyMetadata =
      typeof parsed.ArtifactName === 'string' || typeof parsed.ArtifactType === 'string';
    const fileHint = typeof fileName === 'string' && /trivy/i.test(fileName);
    return hasTrivyMetadata || fileHint;
  }
  return false;
}

function parseTrivyReport(parsed: TrivyReport): ParsedReportSummary {
  const results = Array.isArray(parsed.Results) ? (parsed.Results as TrivyResult[]) : [];
  const findings: NormalizedFinding[] = [];

  for (const result of results) {
    if (!isRecord(result)) {
      continue;
    }
    const target = typeof result.Target === 'string' ? result.Target : undefined;

    if (Array.isArray(result.Vulnerabilities)) {
      for (const rawVuln of result.Vulnerabilities) {
        if (!isRecord(rawVuln)) {
          continue;
        }
        const vuln = rawVuln as TrivyVulnerability;
        const vulnId =
          typeof vuln.VulnerabilityID === 'string' ? vuln.VulnerabilityID : undefined;
        const pkgName = typeof vuln.PkgName === 'string' ? vuln.PkgName : undefined;
        const rawTitle =
          typeof vuln.Title === 'string' && vuln.Title.trim().length > 0
            ? vuln.Title.trim()
            : undefined;
        const title =
          rawTitle ??
          (vulnId && pkgName ? `${vulnId} in ${pkgName}` : vulnId ?? 'Trivy Vulnerability');

        const finding: NormalizedFinding = {
          tool: 'Trivy',
          severity: mapTrivySeverity(vuln.Severity),
          title,
        };

        if (target) {
          finding.filePath = target;
        }
        if (vulnId) {
          finding.ruleId = vulnId;
        }
        if (typeof vuln.Description === 'string' && vuln.Description.trim().length > 0) {
          finding.description = vuln.Description.trim();
        }

        findings.push(finding);
      }
    }

    if (Array.isArray(result.Misconfigurations)) {
      for (const rawMisconf of result.Misconfigurations) {
        if (!isRecord(rawMisconf)) {
          continue;
        }
        const misconf = rawMisconf as TrivyMisconfiguration;
        if (
          typeof misconf.Status === 'string' &&
          misconf.Status.trim().toUpperCase() === 'PASS'
        ) {
          continue;
        }
        const id = typeof misconf.ID === 'string' ? misconf.ID : undefined;
        const rawTitle =
          typeof misconf.Title === 'string' && misconf.Title.trim().length > 0
            ? misconf.Title.trim()
            : undefined;
        const title = rawTitle ?? id ?? 'Trivy Misconfiguration';

        const finding: NormalizedFinding = {
          tool: 'Trivy',
          severity: mapTrivySeverity(misconf.Severity),
          title,
        };

        if (target) {
          finding.filePath = target;
        }
        if (
          isRecord(misconf.CauseMetadata) &&
          typeof misconf.CauseMetadata.StartLine === 'number' &&
          Number.isFinite(misconf.CauseMetadata.StartLine)
        ) {
          finding.line = misconf.CauseMetadata.StartLine;
        }
        if (id) {
          finding.ruleId = id;
        }
        const desc =
          typeof misconf.Description === 'string' && misconf.Description.trim().length > 0
            ? misconf.Description.trim()
            : typeof misconf.Message === 'string' && misconf.Message.trim().length > 0
              ? misconf.Message.trim()
              : undefined;
        if (desc) {
          finding.description = desc;
        }

        findings.push(finding);
      }
    }

    if (Array.isArray(result.Secrets)) {
      for (const rawSecret of result.Secrets) {
        if (!isRecord(rawSecret)) {
          continue;
        }
        const secret = rawSecret as TrivySecret;
        const ruleId =
          typeof secret.RuleID === 'string' && secret.RuleID.trim().length > 0
            ? secret.RuleID.trim()
            : undefined;
        const category =
          typeof secret.Category === 'string' && secret.Category.trim().length > 0
            ? secret.Category.trim()
            : undefined;
        const rawTitle =
          typeof secret.Title === 'string' && secret.Title.trim().length > 0
            ? secret.Title.trim()
            : undefined;
        const title =
          rawTitle ??
          (ruleId ? `Potential secret detected (${ruleId})` : 'Trivy Secret');

        // Never include raw `Match` or `Code` values in title or description.
        const startLine =
          typeof secret.StartLine === 'number' && Number.isFinite(secret.StartLine)
            ? secret.StartLine
            : undefined;
        const locationLabel = target
          ? startLine !== undefined
            ? ` in ${target} at line ${startLine}`
            : ` in ${target}`
          : '';
        const categoryLabel = category ? ` [${category}]` : '';
        const description = `Secret rule ${ruleId ?? 'unknown'}${categoryLabel} matched${locationLabel} (secret value redacted)`;

        const finding: NormalizedFinding = {
          tool: 'Trivy',
          severity: mapTrivySeverity(secret.Severity),
          title,
          description,
        };

        if (target) {
          finding.filePath = target;
        }
        if (startLine !== undefined) {
          finding.line = startLine;
        }
        if (ruleId) {
          finding.ruleId = ruleId;
        }

        findings.push(finding);
      }
    }
  }

  return {
    defectDojoScanType: 'Trivy Scan',
    tool: 'Trivy',
    counts: computeSeverityCounts(findings),
    findings,
  };
}

function isGitleaksReport(parsed: unknown[], fileName?: string): boolean {
  if (parsed.length === 0) {
    return typeof fileName === 'string' && /gitleaks/i.test(fileName);
  }
  return parsed.every(
    (item) =>
      isRecord(item) &&
      typeof item.RuleID === 'string' &&
      typeof item.File === 'string' &&
      typeof item.StartLine === 'number',
  );
}

function parseGitleaksReport(items: GitleaksItem[]): ParsedReportSummary {
  const findings: NormalizedFinding[] = [];

  for (const item of items) {
    if (
      !isRecord(item) ||
      typeof item.RuleID !== 'string' ||
      typeof item.File !== 'string' ||
      typeof item.StartLine !== 'number'
    ) {
      continue;
    }

    const ruleId = item.RuleID;
    const ruleDescription =
      typeof item.Description === 'string' && item.Description.trim().length > 0
        ? item.Description.trim()
        : undefined;

    // Never include raw `Secret` or `Match` values in title or description.
    const title = ruleDescription
      ? `${ruleDescription} (${ruleId})`
      : `Potential secret detected (${ruleId})`;

    const finding: NormalizedFinding = {
      tool: 'Gitleaks',
      severity: 'high',
      title,
      filePath: item.File,
      line: item.StartLine,
      ruleId,
      description: `Secret rule ${ruleId} matched in ${item.File} at line ${item.StartLine} (secret value redacted)`,
    };

    findings.push(finding);
  }

  return {
    defectDojoScanType: 'Gitleaks Scan',
    tool: 'Gitleaks',
    counts: computeSeverityCounts(findings),
    findings,
  };
}

function mapSonarQubeSeverity(rawSeverity: unknown): Severity {
  if (typeof rawSeverity !== 'string') {
    return 'info';
  }
  switch (rawSeverity.toUpperCase()) {
    case 'BLOCKER':
      return 'critical';
    case 'CRITICAL':
    case 'HIGH':
      return 'high';
    case 'MAJOR':
    case 'MEDIUM':
      return 'medium';
    case 'MINOR':
    case 'LOW':
      return 'low';
    case 'INFO':
    default:
      return 'info';
  }
}

function stripSonarComponentPrefix(component: unknown): string | undefined {
  if (typeof component !== 'string' || component.trim().length === 0) {
    return undefined;
  }
  const idx = component.indexOf(':');
  return idx >= 0 ? component.slice(idx + 1) : component;
}

function isSonarQubeIssuesReport(
  parsed: Record<string, unknown>,
  fileName?: string,
): boolean {
  if (!Array.isArray(parsed.issues)) {
    return false;
  }
  if (parsed.issues.length > 0) {
    return parsed.issues.every(
      (item) =>
        isRecord(item) &&
        typeof item.rule === 'string' &&
        typeof item.message === 'string',
    );
  }
  const hasSonarMetadata =
    typeof parsed.projectKey === 'string' || Array.isArray(parsed.hotspots);
  const fileHint = typeof fileName === 'string' && /sonar/i.test(fileName);
  return hasSonarMetadata || fileHint;
}

/**
 * Field subset accepted by DefectDojo's "Generic Findings Import" parser. DefectDojo rejects
 * unknown keys, so only the fields listed here may be emitted.
 */
interface DojoGenericFinding {
  title: string;
  description: string;
  severity: 'Critical' | 'High' | 'Medium' | 'Low' | 'Info';
  file_path?: string;
  line?: number;
  unique_id_from_tool?: string;
  vuln_id_from_tool?: string;
  static_finding: boolean;
  dynamic_finding: boolean;
  active: boolean;
  verified: boolean;
  tags: string[];
}

const DOJO_SEVERITY_LABEL: Record<Severity, DojoGenericFinding['severity']> = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  info: 'Info',
};

function buildSonarQubeDojoFinding(input: {
  key: unknown;
  title: string;
  description: string;
  severity: Severity;
  filePath?: string;
  line?: number;
  ruleId: string;
}): DojoGenericFinding {
  const finding: DojoGenericFinding = {
    title: input.title,
    description: input.description,
    severity: DOJO_SEVERITY_LABEL[input.severity],
    vuln_id_from_tool: input.ruleId,
    static_finding: true,
    dynamic_finding: false,
    active: true,
    verified: false,
    tags: ['sonarqube'],
  };
  if (typeof input.key === 'string' && input.key.trim().length > 0) {
    finding.unique_id_from_tool = input.key.trim();
  }
  if (input.filePath) {
    finding.file_path = input.filePath;
  }
  if (input.line !== undefined) {
    finding.line = input.line;
  }
  return finding;
}

const SONAR_CLOSED_STATUSES = new Set(['CLOSED', 'RESOLVED', 'FIXED', 'FALSE_POSITIVE', 'ACCEPTED', 'WONTFIX']);

/**
 * SonarQube keeps fixed / resolved issues on the same project key after a re-scan
 * (status CLOSED/RESOLVED, resolution FIXED/REMOVED/FALSE-POSITIVE...). They must not
 * be reported as open findings. Reviewed hotspots (status REVIEWED) are skipped as well.
 */
function isSonarItemClosed(item: {
  status?: unknown;
  issueStatus?: unknown;
  resolution?: unknown;
}): boolean {
  const upper = (v: unknown): string => (typeof v === 'string' ? v.trim().toUpperCase() : '');
  if (upper(item.resolution)) return true;
  if (SONAR_CLOSED_STATUSES.has(upper(item.status))) return true;
  if (upper(item.status) === 'REVIEWED') return true;
  return SONAR_CLOSED_STATUSES.has(upper(item.issueStatus));
}

function parseSonarQubeIssuesReport(
  parsed: SonarQubeIssuesReport,
): ParsedReportSummary {
  const issues = Array.isArray(parsed.issues)
    ? (parsed.issues as SonarQubeIssueItem[])
    : [];
  const hotspots = Array.isArray(parsed.hotspots)
    ? (parsed.hotspots as SonarQubeHotspotItem[])
    : [];

  const findings: NormalizedFinding[] = [];
  const dojoFindings: DojoGenericFinding[] = [];

  for (const item of issues) {
    if (!isRecord(item) || typeof item.rule !== 'string' || isSonarItemClosed(item)) {
      continue;
    }
    const message =
      typeof item.message === 'string' && item.message.trim().length > 0
        ? item.message.trim()
        : undefined;
    const severity = mapSonarQubeSeverity(item.severity);
    const line =
      typeof item.line === 'number' && Number.isFinite(item.line) ? item.line : undefined;
    const filePath = stripSonarComponentPrefix(item.component);

    const finding: NormalizedFinding = {
      tool: 'SonarQube',
      severity,
      title: message ?? item.rule,
      ruleId: item.rule,
    };
    if (filePath) {
      finding.filePath = filePath;
    }
    if (line !== undefined) {
      finding.line = line;
    }
    if (message) {
      finding.description = message;
    }
    findings.push(finding);

    if (item.rule.trim().length > 0) {
      const type = typeof item.type === 'string' && item.type.trim() ? ` (${item.type.trim()})` : '';
      dojoFindings.push(
        buildSonarQubeDojoFinding({
          key: item.key,
          title: message ?? item.rule.trim(),
          description: `${message ?? item.rule.trim()}\nSonarQube rule: ${item.rule.trim()}${type}`,
          severity,
          filePath,
          line,
          ruleId: item.rule.trim(),
        }),
      );
    }
  }

  for (const hs of hotspots) {
    if (!isRecord(hs) || isSonarItemClosed(hs)) {
      continue;
    }
    const message =
      typeof hs.message === 'string' && hs.message.trim().length > 0
        ? hs.message.trim()
        : undefined;
    const ruleId =
      typeof hs.securityCategory === 'string' && hs.securityCategory.trim().length > 0
        ? hs.securityCategory.trim()
        : 'security-hotspot';
    const severity = mapSonarQubeSeverity(hs.vulnerabilityProbability);
    const line = typeof hs.line === 'number' && Number.isFinite(hs.line) ? hs.line : undefined;
    const filePath = stripSonarComponentPrefix(hs.component);

    const finding: NormalizedFinding = {
      tool: 'SonarQube',
      severity,
      title: message ?? `Security Hotspot (${ruleId})`,
      ruleId,
    };
    if (filePath) {
      finding.filePath = filePath;
    }
    if (line !== undefined) {
      finding.line = line;
    }
    if (message) {
      finding.description = message;
    }
    findings.push(finding);

    const title = message ?? `Security Hotspot (${ruleId})`;
    dojoFindings.push(
      buildSonarQubeDojoFinding({
        key: hs.key,
        title,
        description: `${title}\nSonarQube security category: ${ruleId} (SECURITY_HOTSPOT)`,
        severity,
        filePath,
        line,
        ruleId,
      }),
    );
  }

  const hasDojoFindings = dojoFindings.length > 0;
  return {
    defectDojoScanType: hasDojoFindings ? 'Generic Findings Import' : '',
    tool: 'SonarQube',
    counts: computeSeverityCounts(findings),
    findings,
    dojoGenericJson: hasDojoFindings
      ? JSON.stringify({ findings: dojoFindings }, null, 2)
      : undefined,
  };
}

export function parseReportAuto(
  rawContent: string,
  fileName?: string,
): ParsedReportSummary | null {
  try {
    if (typeof rawContent !== 'string' || rawContent.trim().length === 0) {
      return null;
    }

    const parsed: unknown = JSON.parse(rawContent);

    if (Array.isArray(parsed)) {
      if (isGitleaksReport(parsed, fileName)) {
        return parseGitleaksReport(parsed as GitleaksItem[]);
      }
      return null;
    }

    if (!isRecord(parsed)) {
      return null;
    }

    if (isSarifReport(parsed)) {
      return parseSarifObject(parsed as SarifLog);
    }

    if (isSemgrepReport(parsed, fileName)) {
      return parseSemgrepReport(parsed as SemgrepReport);
    }

    if (isTrivyReport(parsed, fileName)) {
      return parseTrivyReport(parsed as TrivyReport);
    }

    if (isSonarQubeIssuesReport(parsed, fileName)) {
      return parseSonarQubeIssuesReport(parsed as SonarQubeIssuesReport);
    }

    return null;
  } catch {
    return null;
  }
}
