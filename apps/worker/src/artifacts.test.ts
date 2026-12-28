import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { extractSafeArtifacts, ScanArtifactCollector } from './artifacts.js';

const SONAR_REPORT = {
  projectKey: 'my-app',
  issues: [
    {
      key: 'AY1',
      rule: 'typescript:S3649',
      severity: 'BLOCKER',
      component: 'my-app:src/db/query.ts',
      line: 42,
      message: 'Change this code to not construct SQL queries directly.',
      type: 'VULNERABILITY',
    },
  ],
  hotspots: [],
};

describe('extractSafeArtifacts — SonarQube to DefectDojo Generic Findings', () => {
  let root: string;
  let workspace: string;
  let dest: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'artifacts-test-'));
    workspace = join(root, 'workspace');
    dest = join(root, 'artifacts');
    await mkdir(workspace, { recursive: true });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('writes a Generic Findings file next to the report and queues it for DefectDojo', async () => {
    await writeFile(join(workspace, 'sonarqube-issues.json'), JSON.stringify(SONAR_REPORT));

    const result = await extractSafeArtifacts(workspace, ['sonarqube-issues.json'], dest);

    expect(result.dojoItems).toEqual([
      {
        filePath: join(dest, 'sonarqube-issues.dojo-generic.json'),
        relativePath: 'sonarqube-issues.dojo-generic.json',
        scanType: 'Generic Findings Import',
        tool: 'SonarQube',
      },
    ]);

    const generic = JSON.parse(
      await readFile(join(dest, 'sonarqube-issues.dojo-generic.json'), 'utf8'),
    ) as { findings: Array<{ unique_id_from_tool: string; severity: string }> };
    expect(generic.findings).toHaveLength(1);
    expect(generic.findings[0]).toMatchObject({
      unique_id_from_tool: 'AY1',
      severity: 'Critical',
    });

    // The original SonarQube export is still kept as an artifact for download.
    expect(await readFile(join(dest, 'sonarqube-issues.json'), 'utf8')).toContain('AY1');
  });

  it('keeps the Generic file in the same folder as a nested report', async () => {
    await mkdir(join(workspace, 'reports'), { recursive: true });
    await writeFile(
      join(workspace, 'reports', 'sonarqube-issues.json'),
      JSON.stringify(SONAR_REPORT),
    );

    const result = await extractSafeArtifacts(workspace, ['reports/sonarqube-issues.json'], dest);

    expect(result.dojoItems).toHaveLength(1);
    expect(result.dojoItems[0]?.relativePath).toBe('reports/sonarqube-issues.dojo-generic.json');
    expect(result.dojoItems[0]?.filePath).toBe(
      join(dest, 'reports', 'sonarqube-issues.dojo-generic.json'),
    );
  });

  it('does not queue a Generic file for an empty SonarQube report', async () => {
    await writeFile(
      join(workspace, 'sonarqube-issues.json'),
      JSON.stringify({ projectKey: 'clean', issues: [], hotspots: [] }),
    );

    const result = await extractSafeArtifacts(workspace, ['sonarqube-issues.json'], dest);

    expect(result.dojoItems).toEqual([]);
    // The tool did run: comparisons must be able to tell "found nothing" from "did not run"
    expect(result.tools).toEqual(['SonarQube']);
  });

  it('writes a normalized Semgrep file for DefectDojo without modifying the original artifact', async () => {
    const rawSemgrep = JSON.stringify({
      version: '1.90.0',
      errors: [],
      results: [
        {
          check_id: 'js.xss',
          path: 'src/a.ts',
          start: { line: 10, col: 2 },
          extra: { message: 'XSS A', severity: 'ERROR', fingerprint: 'requires login' },
        },
        {
          check_id: 'js.xss',
          path: 'src/b.ts',
          start: { line: 20, col: 4 },
          extra: { message: 'XSS B', severity: 'ERROR', fingerprint: 'requires login' },
        },
      ],
    });
    await writeFile(join(workspace, 'semgrep.json'), rawSemgrep, 'utf8');

    const result = await extractSafeArtifacts(workspace, ['semgrep.json'], dest);

    expect(result.dojoItems).toEqual([
      {
        filePath: join(dest, 'semgrep.dojo-normalized.json'),
        relativePath: 'semgrep.dojo-normalized.json',
        scanType: 'Semgrep JSON Report',
        tool: 'Semgrep',
      },
    ]);

    // Original file stays untouched for user download
    const original = await readFile(join(dest, 'semgrep.json'), 'utf8');
    expect(original).toBe(rawSemgrep);

    // Normalized file has unique hashes
    const normalized = JSON.parse(
      await readFile(join(dest, 'semgrep.dojo-normalized.json'), 'utf8'),
    ) as { results: Array<{ extra: { fingerprint: string } }> };
    expect(normalized.results[0]!.extra.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(normalized.results[1]!.extra.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(normalized.results[0]!.extra.fingerprint).not.toBe(
      normalized.results[1]!.extra.fingerprint,
    );
  });

  it('queues the original Semgrep report when fingerprints are already real and unique', async () => {
    const rawSemgrep = JSON.stringify({
      version: '1.90.0',
      errors: [],
      results: [
        {
          check_id: 'js.xss',
          path: 'src/a.ts',
          start: { line: 10, col: 2 },
          extra: { message: 'XSS A', severity: 'ERROR', fingerprint: 'real-fp-a' },
        },
        {
          check_id: 'js.xss',
          path: 'src/b.ts',
          start: { line: 20, col: 4 },
          extra: { message: 'XSS B', severity: 'ERROR', fingerprint: 'real-fp-b' },
        },
      ],
    });
    await writeFile(join(workspace, 'semgrep.json'), rawSemgrep, 'utf8');

    const result = await extractSafeArtifacts(workspace, ['semgrep.json'], dest);

    expect(result.dojoItems).toEqual([
      {
        filePath: join(dest, 'semgrep.json'),
        relativePath: 'semgrep.json',
        scanType: 'Semgrep JSON Report',
        tool: 'Semgrep',
      },
    ]);
    const entries = await readdir(dest);
    expect(entries).toEqual(['semgrep.json']);
  });
});

describe('ScanArtifactCollector — incremental per-job extraction', () => {
  let root: string;
  let workspace: string;
  let dest: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'artifacts-collector-test-'));
    workspace = join(root, 'workspace');
    dest = join(root, 'artifacts');
    await mkdir(workspace, { recursive: true });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('extracts files immediately per job and merges summary across jobs without leaving temp files', async () => {
    const collector = new ScanArtifactCollector();

    // Job 1 finishes and produces an HTML report
    await writeFile(join(workspace, 'gitleaks.html'), '<h1>clean</h1>', 'utf8');
    const job1 = await collector.extract(workspace, ['gitleaks.html'], dest);
    expect(job1.files).toEqual([join(dest, 'gitleaks.html')]);
    expect(await readFile(join(dest, 'gitleaks.html'), 'utf8')).toBe('<h1>clean</h1>');

    // Job 2 finishes later and produces a SonarQube report
    await writeFile(join(workspace, 'sonarqube-issues.json'), JSON.stringify(SONAR_REPORT), 'utf8');
    const job2 = await collector.extract(workspace, ['sonarqube-issues.json'], dest);
    expect(job2.dojoItems).toHaveLength(1);

    const summary = collector.getSummary();
    expect(summary.files).toContain(join(dest, 'gitleaks.html'));
    expect(summary.files).toContain(join(dest, 'sonarqube-issues.json'));
    expect(summary.files).toContain(join(dest, 'sonarqube-issues.dojo-generic.json'));
    expect(summary.findings).toHaveLength(1);
    expect(summary.counts.critical).toBe(1);
    expect(summary.dojoItems).toHaveLength(1);

    const entries = await readdir(dest);
    expect(entries.some((name) => name.startsWith('.sentinelci-tmp-'))).toBe(false);
  });

  it('deduplicates findings and dojoItems when a later job re-extracts or overwrites the same path', async () => {
    const collector = new ScanArtifactCollector();

    await writeFile(join(workspace, 'sonarqube-issues.json'), JSON.stringify(SONAR_REPORT), 'utf8');
    await collector.extract(workspace, ['sonarqube-issues.json'], dest);

    // Later job overwrites the same report with 2 issues (or re-matches via glob)
    const updatedReport = {
      projectKey: 'my-app',
      issues: [
        ...SONAR_REPORT.issues,
        {
          key: 'AY2',
          rule: 'typescript:S2068',
          severity: 'MAJOR',
          component: 'my-app:src/auth.ts',
          line: 10,
          message: 'Hardcoded secret',
          type: 'VULNERABILITY',
        },
      ],
      hotspots: [],
    };
    await writeFile(join(workspace, 'sonarqube-issues.json'), JSON.stringify(updatedReport), 'utf8');
    await collector.extract(workspace, ['*.json'], dest);

    const summary = collector.getSummary();
    expect(summary.findings).toHaveLength(2);
    expect(summary.dojoItems).toHaveLength(1);
    expect(summary.files.filter((f) => f === join(dest, 'sonarqube-issues.json'))).toHaveLength(1);
  });

  it('does not infinitely recurse or OOM when workspace contains circular directory symlinks', async () => {
    const subDir = join(workspace, 'reports');
    await mkdir(subDir, { recursive: true });
    await writeFile(join(subDir, 'gitleaks.html'), '<h1>ok</h1>', 'utf8');

    // Create a circular symlink inside reports pointing back to workspace root
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    await symlink(workspace, join(subDir, 'loop-to-root'), linkType);

    const result = await extractSafeArtifacts(workspace, ['**/*.html'], dest);
    expect(result.files).toEqual([join(dest, 'reports', 'gitleaks.html')]);
  });
});
