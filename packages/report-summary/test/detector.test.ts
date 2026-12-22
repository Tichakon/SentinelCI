import { describe, expect, it } from 'vitest';
import { parseReportAuto } from '../src/detector.js';

describe('parseReportAuto', () => {
  it('auto-detects and parses SARIF 2.1.0 reports', () => {
    const sarif = {
      version: '2.1.0',
      runs: [
        {
          tool: { driver: { name: 'Semgrep OSS' } },
          results: [
            {
              ruleId: 'python.lang.security.audit.exec-detected',
              level: 'error',
              message: { text: 'Detected the use of exec().' },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: 'app/runner.py' },
                    region: { startLine: 12 },
                  },
                },
              ],
            },
          ],
        },
      ],
    };

    const summary = parseReportAuto(JSON.stringify(sarif), 'semgrep.sarif');
    expect(summary).not.toBeNull();
    expect(summary?.defectDojoScanType).toBe('SARIF');
    expect(summary?.tool).toBe('Semgrep OSS');
    expect(summary?.counts).toEqual({
      critical: 0,
      high: 1,
      medium: 0,
      low: 0,
      info: 0,
      total: 1,
    });
    expect(summary?.findings[0]).toMatchObject({
      tool: 'Semgrep OSS',
      severity: 'high',
      filePath: 'app/runner.py',
      line: 12,
      ruleId: 'python.lang.security.audit.exec-detected',
    });
  });

  it('auto-detects and parses Semgrep JSON reports', () => {
    const semgrep = {
      version: '1.90.0',
      errors: [],
      results: [
        {
          check_id: 'javascript.express.security.audit.xss',
          path: 'src/routes/search.ts',
          start: { line: 27, col: 5 },
          extra: {
            message: 'Unescaped user input rendered in response.',
            severity: 'ERROR',
          },
        },
        {
          check_id: 'javascript.lang.best-practice.console-log',
          path: 'src/index.ts',
          start: { line: 4, col: 1 },
          extra: {
            message: 'Avoid console.log in production.',
            severity: 'WARNING',
          },
        },
        {
          check_id: 'javascript.lang.security.hardcoded-token',
          path: 'src/config.ts',
          start: { line: 9, col: 1 },
          extra: {
            message: 'Critical hardcoded token.',
            severity: 'CRITICAL',
          },
        },
      ],
    };

    const summary = parseReportAuto(JSON.stringify(semgrep), 'semgrep.json');
    expect(summary).not.toBeNull();
    expect(summary?.defectDojoScanType).toBe('Semgrep JSON Report');
    expect(summary?.tool).toBe('Semgrep');
    expect(summary?.counts).toEqual({
      critical: 1,
      high: 1,
      medium: 1,
      low: 0,
      info: 0,
      total: 3,
    });
    expect(summary?.findings[0]).toEqual({
      tool: 'Semgrep',
      severity: 'high',
      title: 'Unescaped user input rendered in response.',
      filePath: 'src/routes/search.ts',
      line: 27,
      ruleId: 'javascript.express.security.audit.xss',
      description: 'Unescaped user input rendered in response.',
    });
  });

  it('normalizes Semgrep fingerprints when set to "requires login" and produces deterministic unique hashes', () => {
    const semgrep = {
      version: '1.90.0',
      errors: [],
      results: [
        {
          check_id: 'javascript.express.security.audit.xss',
          path: 'src/routes/search.ts',
          start: { line: 27, col: 5 },
          extra: {
            message: 'XSS 1',
            severity: 'ERROR',
            fingerprint: 'requires login',
            lines: 'requires login',
          },
        },
        {
          check_id: 'javascript.express.security.audit.xss',
          path: 'src/routes/search.ts',
          start: { line: 42, col: 9 },
          extra: {
            message: 'XSS 2',
            severity: 'ERROR',
            fingerprint: 'requires login',
            lines: 'requires login',
          },
        },
      ],
    };

    const raw = JSON.stringify(semgrep);
    const first = parseReportAuto(raw, 'semgrep.json');
    const second = parseReportAuto(raw, 'semgrep.json');

    expect(first?.defectDojoScanType).toBe('Semgrep JSON Report');
    expect(first?.dojoUploadSuffix).toBe('.dojo-normalized.json');
    expect(first?.dojoUploadJson).toBeDefined();
    expect(first?.dojoUploadJson).toBe(second?.dojoUploadJson);

    const normalized = JSON.parse(first!.dojoUploadJson!) as {
      results: Array<{ extra: { fingerprint: string } }>;
    };
    expect(normalized.results).toHaveLength(2);
    const fp0 = normalized.results[0]!.extra.fingerprint;
    const fp1 = normalized.results[1]!.extra.fingerprint;
    expect(fp0).toMatch(/^[a-f0-9]{64}$/);
    expect(fp1).toMatch(/^[a-f0-9]{64}$/);
    expect(fp0).not.toBe(fp1);
  });

  it('normalizes missing or duplicate Semgrep fingerprints while keeping unique real fingerprints intact', () => {
    const semgrep = {
      version: '1.90.0',
      errors: [],
      results: [
        {
          check_id: 'rule.a',
          path: 'a.ts',
          start: { line: 1, col: 1 },
          extra: { message: 'A', severity: 'WARNING', fingerprint: 'real-unique-fp-1' },
        },
        {
          check_id: 'rule.b',
          path: 'b.ts',
          start: { line: 2, col: 1 },
          extra: { message: 'B', severity: 'WARNING', fingerprint: 'dup-fp' },
        },
        {
          check_id: 'rule.c',
          path: 'c.ts',
          start: { line: 3, col: 1 },
          extra: { message: 'C', severity: 'WARNING', fingerprint: 'dup-fp' },
        },
      ],
    };

    const summary = parseReportAuto(JSON.stringify(semgrep), 'semgrep.json');
    expect(summary?.dojoUploadJson).toBeDefined();

    const normalized = JSON.parse(summary!.dojoUploadJson!) as {
      results: Array<{ extra: { fingerprint: string } }>;
    };
    expect(normalized.results[0]!.extra.fingerprint).toBe('real-unique-fp-1');
    expect(normalized.results[1]!.extra.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(normalized.results[2]!.extra.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(normalized.results[1]!.extra.fingerprint).not.toBe(
      normalized.results[2]!.extra.fingerprint,
    );
  });

  it('does not produce dojoUploadJson when Semgrep already has unique real fingerprints', () => {
    const semgrep = {
      version: '1.90.0',
      errors: [],
      results: [
        {
          check_id: 'rule.a',
          path: 'a.ts',
          start: { line: 1, col: 1 },
          extra: { message: 'A', severity: 'WARNING', fingerprint: 'real-fp-1' },
        },
        {
          check_id: 'rule.b',
          path: 'b.ts',
          start: { line: 2, col: 1 },
          extra: { message: 'B', severity: 'WARNING', fingerprint: 'real-fp-2' },
        },
      ],
    };

    const summary = parseReportAuto(JSON.stringify(semgrep), 'semgrep.json');
    expect(summary?.defectDojoScanType).toBe('Semgrep JSON Report');
    expect(summary?.dojoUploadJson).toBeUndefined();
  });

  it('auto-detects and parses Trivy JSON reports (vulnerabilities and misconfigurations)', () => {
    const trivy = {
      SchemaVersion: 2,
      Results: [
        {
          Target: 'package-lock.json',
          Class: 'lang-pkgs',
          Type: 'npm',
          Vulnerabilities: [
            {
              VulnerabilityID: 'CVE-2024-12345',
              PkgName: 'lodash',
              Title: 'Prototype Pollution in lodash',
              Description: 'A prototype pollution vulnerability affects lodash.',
              Severity: 'CRITICAL',
            },
            {
              VulnerabilityID: 'CVE-2024-67890',
              PkgName: 'axios',
              Title: 'SSRF in axios',
              Description: 'Server-side request forgery.',
              Severity: 'HIGH',
            },
          ],
        },
        {
          Target: 'Dockerfile',
          Class: 'config',
          Type: 'dockerfile',
          Misconfigurations: [
            {
              ID: 'DS002',
              Title: 'Image user should not be root',
              Description: 'Running containers with root user can lead to container escape.',
              Severity: 'MEDIUM',
              CauseMetadata: { StartLine: 15 },
            },
          ],
        },
      ],
    };

    const summary = parseReportAuto(JSON.stringify(trivy), 'trivy-report.json');
    expect(summary).not.toBeNull();
    expect(summary?.defectDojoScanType).toBe('Trivy Scan');
    expect(summary?.tool).toBe('Trivy');
    expect(summary?.counts).toEqual({
      critical: 1,
      high: 1,
      medium: 1,
      low: 0,
      info: 0,
      total: 3,
    });
    expect(summary?.findings[0]).toEqual({
      tool: 'Trivy',
      severity: 'critical',
      title: 'Prototype Pollution in lodash',
      filePath: 'package-lock.json',
      ruleId: 'CVE-2024-12345',
      description: 'A prototype pollution vulnerability affects lodash.',
    });
    expect(summary?.findings[2]).toEqual({
      tool: 'Trivy',
      severity: 'medium',
      title: 'Image user should not be root',
      filePath: 'Dockerfile',
      line: 15,
      ruleId: 'DS002',
      description: 'Running containers with root user can lead to container escape.',
    });
  });

  it('parses Trivy Secrets WITHOUT leaking raw Match/Code, skips PASS misconfigurations, and accepts clean reports without Results', () => {
    const rawSecret = 'AKIAIOSFODNN7EXAMPLE_SECRET';
    const trivyWithSecretsAndPass = {
      SchemaVersion: 2,
      ArtifactName: '.',
      ArtifactType: 'filesystem',
      Results: [
        {
          Target: '.env',
          Class: 'secret',
          Secrets: [
            {
              RuleID: 'aws-access-key-id',
              Category: 'AWS',
              Severity: 'CRITICAL',
              Title: 'AWS Access Key ID',
              StartLine: 3,
              EndLine: 3,
              Match: `AWS_ACCESS_KEY_ID=${rawSecret}`,
              Code: {
                Lines: [{ Number: 3, Content: `AWS_ACCESS_KEY_ID=${rawSecret}` }],
              },
            },
          ],
        },
        {
          Target: 'Dockerfile',
          Class: 'config',
          Misconfigurations: [
            {
              ID: 'DS001',
              Title: 'Healthcheck present',
              Severity: 'LOW',
              Status: 'PASS',
            },
            {
              ID: 'DS002',
              Title: 'Image user should not be root',
              Severity: 'HIGH',
              Status: 'FAIL',
              CauseMetadata: { StartLine: 10 },
            },
          ],
        },
      ],
    };

    const summary = parseReportAuto(JSON.stringify(trivyWithSecretsAndPass), 'trivy.json');
    expect(summary).not.toBeNull();
    expect(summary?.tool).toBe('Trivy');
    expect(summary?.defectDojoScanType).toBe('Trivy Scan');
    expect(summary?.counts).toEqual({
      critical: 1,
      high: 1,
      medium: 0,
      low: 0,
      info: 0,
      total: 2,
    });
    expect(summary?.findings[0]).toMatchObject({
      tool: 'Trivy',
      severity: 'critical',
      title: 'AWS Access Key ID',
      filePath: '.env',
      line: 3,
      ruleId: 'aws-access-key-id',
    });
    expect(summary?.findings[1]).toMatchObject({
      tool: 'Trivy',
      severity: 'high',
      ruleId: 'DS002',
      filePath: 'Dockerfile',
      line: 10,
    });
    // Raw secret value must never appear anywhere in parsed summary
    expect(JSON.stringify(summary)).not.toContain(rawSecret);

    // Clean Trivy report with no Results property at all
    const cleanTrivy = {
      SchemaVersion: 2,
      ArtifactName: '.',
      ArtifactType: 'filesystem',
    };
    const cleanSummary = parseReportAuto(JSON.stringify(cleanTrivy), 'trivy-clean.json');
    expect(cleanSummary).not.toBeNull();
    expect(cleanSummary?.tool).toBe('Trivy');
    expect(cleanSummary?.defectDojoScanType).toBe('Trivy Scan');
    expect(cleanSummary?.counts.total).toBe(0);
  });

  it('auto-detects and parses Gitleaks JSON WITHOUT leaking raw Secret or Match values', () => {
    const rawSecretValue = 'glpat-SUPER_SECRET_TOKEN_9876543210';
    const rawMatchLine = `GITLAB_TOKEN="${rawSecretValue}"`;

    const gitleaks = [
      {
        Description: 'GitLab Personal Access Token',
        StartLine: 14,
        EndLine: 14,
        StartColumn: 15,
        EndColumn: 50,
        Match: rawMatchLine,
        Secret: rawSecretValue,
        File: '.env.production',
        Commit: 'abc123def',
        RuleID: 'gitlab-pat',
        Fingerprint: 'abc123def:.env.production:gitlab-pat:14',
      },
    ];

    const summary = parseReportAuto(JSON.stringify(gitleaks), 'gitleaks-report.json');
    expect(summary).not.toBeNull();
    expect(summary?.defectDojoScanType).toBe('Gitleaks Scan');
    expect(summary?.tool).toBe('Gitleaks');
    expect(summary?.counts).toEqual({
      critical: 0,
      high: 1,
      medium: 0,
      low: 0,
      info: 0,
      total: 1,
    });

    const finding = summary?.findings[0];
    expect(finding).toMatchObject({
      tool: 'Gitleaks',
      severity: 'high',
      filePath: '.env.production',
      line: 14,
      ruleId: 'gitlab-pat',
    });

    // Critical security assertion: raw secret and match must NEVER appear anywhere in parsed summary
    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain(rawSecretValue);
    expect(serialized).not.toContain(rawMatchLine);
    expect(serialized).not.toContain('SUPER_SECRET_TOKEN');
  });

  it('handles empty Gitleaks array when fileName hints gitleaks', () => {
    const summary = parseReportAuto('[]', 'gitleaks.json');
    expect(summary).not.toBeNull();
    expect(summary?.defectDojoScanType).toBe('Gitleaks Scan');
    expect(summary?.counts.total).toBe(0);
  });

  it('auto-detects and parses SonarQube issues JSON export reports', () => {
    const sonarReport = {
      projectKey: 'my-app',
      issues: [
        {
          key: 'AY1',
          rule: 'typescript:S3649',
          severity: 'BLOCKER',
          component: 'my-app:src/db/query.ts',
          line: 42,
          message: 'Change this code to not construct SQL queries directly from user-controlled data.',
          type: 'VULNERABILITY',
        },
        {
          key: 'AY2',
          rule: 'typescript:S2068',
          severity: 'CRITICAL',
          component: 'my-app:src/config.ts',
          line: 10,
          message: 'Credentials should not be hard-coded.',
          type: 'VULNERABILITY',
        },
        {
          key: 'AY3',
          rule: 'typescript:S3776',
          severity: 'MAJOR',
          component: 'my-app:src/app.ts',
          line: 88,
          message: 'Refactor this function to reduce its Cognitive Complexity.',
          type: 'CODE_SMELL',
        },
        {
          key: 'AY4',
          rule: 'typescript:S1135',
          severity: 'INFO',
          component: 'my-app:src/utils.ts',
          message: 'Complete the task associated to this TODO comment.',
          type: 'CODE_SMELL',
        },
      ],
      hotspots: [
        {
          key: 'HS1',
          component: 'my-app:src/auth.ts',
          line: 15,
          message: 'Make sure using a weak hashing algorithm is safe here.',
          vulnerabilityProbability: 'HIGH',
          securityCategory: 'weak-cryptography',
        },
      ],
    };

    const summary = parseReportAuto(JSON.stringify(sonarReport), 'sonarqube-issues.json');
    expect(summary).not.toBeNull();
    expect(summary?.tool).toBe('SonarQube');
    expect(summary?.defectDojoScanType).toBe('Generic Findings Import');
    expect(summary?.counts).toEqual({
      critical: 1,
      high: 2,
      medium: 1,
      low: 0,
      info: 1,
      total: 5,
    });
    expect(summary?.findings[0]).toMatchObject({
      tool: 'SonarQube',
      severity: 'critical',
      filePath: 'src/db/query.ts',
      line: 42,
      ruleId: 'typescript:S3649',
    });
    expect(summary?.findings[4]).toMatchObject({
      tool: 'SonarQube',
      severity: 'high',
      filePath: 'src/auth.ts',
      line: 15,
      ruleId: 'weak-cryptography',
    });
  });

  it('builds a DefectDojo Generic Findings payload from SonarQube issues and hotspots', () => {
    const sonarReport = {
      projectKey: 'my-app',
      issues: [
        {
          key: 'AY1',
          rule: 'typescript:S3649',
          severity: 'BLOCKER',
          component: 'my-app:src/db/query.ts',
          line: 42,
          message: 'Change this code to not construct SQL queries directly from user-controlled data.',
          type: 'VULNERABILITY',
        },
        {
          key: 'AY4',
          rule: 'typescript:S1135',
          severity: 'INFO',
          component: 'my-app:src/utils.ts',
          message: 'Complete the task associated to this TODO comment.',
          type: 'CODE_SMELL',
        },
      ],
      hotspots: [
        {
          key: 'HS1',
          component: 'my-app:src/auth.ts',
          line: 15,
          message: 'Make sure using a weak hashing algorithm is safe here.',
          vulnerabilityProbability: 'HIGH',
          securityCategory: 'weak-cryptography',
        },
      ],
    };

    const summary = parseReportAuto(JSON.stringify(sonarReport), 'sonarqube-issues.json');
    expect(summary?.defectDojoScanType).toBe('Generic Findings Import');
    expect(summary?.dojoGenericJson).toBeDefined();

    const payload = JSON.parse(summary?.dojoGenericJson ?? '{}') as {
      findings: Array<Record<string, unknown>>;
    };
    expect(Object.keys(payload)).toEqual(['findings']);
    expect(payload.findings).toHaveLength(3);

    expect(payload.findings[0]).toEqual({
      title: 'Change this code to not construct SQL queries directly from user-controlled data.',
      description:
        'Change this code to not construct SQL queries directly from user-controlled data.\nSonarQube rule: typescript:S3649 (VULNERABILITY)',
      severity: 'Critical',
      file_path: 'src/db/query.ts',
      line: 42,
      unique_id_from_tool: 'AY1',
      vuln_id_from_tool: 'typescript:S3649',
      static_finding: true,
      dynamic_finding: false,
      active: true,
      verified: false,
      tags: ['sonarqube'],
    });

    expect(payload.findings[1]).toMatchObject({
      severity: 'Info',
      unique_id_from_tool: 'AY4',
    });
    expect(payload.findings[1]).not.toHaveProperty('line');

    expect(payload.findings[2]).toMatchObject({
      title: 'Make sure using a weak hashing algorithm is safe here.',
      severity: 'High',
      file_path: 'src/auth.ts',
      line: 15,
      unique_id_from_tool: 'HS1',
      vuln_id_from_tool: 'weak-cryptography',
    });
  });

  it('never puts unknown keys, tokens, or project metadata into the Generic payload', () => {
    const summary = parseReportAuto(
      JSON.stringify({
        projectKey: 'my-app',
        token: 'squ_supersecret',
        issues: [
          {
            key: 'AY9',
            rule: 'typescript:S2068',
            severity: 'CRITICAL',
            component: 'my-app:src/config.ts',
            message: 'Credentials should not be hard-coded.',
          },
        ],
      }),
      'sonarqube-issues.json',
    );
    const raw = summary?.dojoGenericJson ?? '';
    expect(raw).not.toContain('squ_supersecret');
    expect(raw).not.toContain('projectKey');

    const finding = (JSON.parse(raw) as { findings: Array<Record<string, unknown>> }).findings[0];
    const allowed = new Set([
      'title',
      'description',
      'severity',
      'file_path',
      'line',
      'unique_id_from_tool',
      'vuln_id_from_tool',
      'static_finding',
      'dynamic_finding',
      'active',
      'verified',
      'tags',
    ]);
    for (const key of Object.keys(finding)) {
      expect(allowed.has(key)).toBe(true);
    }
  });

  it('omits the Generic payload and DefectDojo scan type when there are no SonarQube findings', () => {
    const summary = parseReportAuto(
      JSON.stringify({ projectKey: 'clean-app', issues: [], hotspots: [] }),
      'sonarqube-issues.json',
    );
    expect(summary?.defectDojoScanType).toBe('');
    expect(summary?.dojoGenericJson).toBeUndefined();
  });

  it('handles empty SonarQube issues JSON when fileName hints sonarqube', () => {
    const summary = parseReportAuto(
      JSON.stringify({ projectKey: 'clean-app', issues: [], hotspots: [] }),
      'sonarqube-issues.json',
    );
    expect(summary).not.toBeNull();
    expect(summary?.tool).toBe('SonarQube');
    expect(summary?.counts.total).toBe(0);
  });

  it('returns null cleanly on invalid JSON, empty content, or unrecognized formats (never throws)', () => {
    expect(parseReportAuto('')).toBeNull();
    expect(parseReportAuto('   ')).toBeNull();
    expect(parseReportAuto('{not valid json')).toBeNull();
    expect(parseReportAuto('42')).toBeNull();
    expect(parseReportAuto('"hello"')).toBeNull();
    expect(parseReportAuto('[]')).toBeNull();
    expect(parseReportAuto(JSON.stringify({ foo: 'bar', items: [1, 2, 3] }))).toBeNull();
    expect(parseReportAuto(JSON.stringify([{ unrelated: true }]))).toBeNull();
  });

  it('skips SonarQube issues and hotspots that are already fixed or resolved (re-scan of the same branch)', () => {
    const issue = (key: string, extra: Record<string, unknown>) => ({
      key,
      rule: 'csharpsquid:S1',
      severity: 'MAJOR',
      component: 'proj:src/a.cs',
      line: 1,
      message: key,
      type: 'CODE_SMELL',
      ...extra,
    });
    const sonarReport = {
      projectKey: 'proj-main',
      issues: [
        issue('open', { status: 'OPEN', issueStatus: 'OPEN' }),
        issue('confirmed', { status: 'CONFIRMED', issueStatus: 'CONFIRMED' }),
        issue('reopened', { status: 'REOPENED' }),
        issue('no-status-fields', {}),
        issue('closed', { status: 'CLOSED', resolution: 'FIXED' }),
        issue('resolved', { status: 'RESOLVED', resolution: 'WONTFIX' }),
        issue('fixed-new-model', { issueStatus: 'FIXED' }),
        issue('false-positive', { issueStatus: 'FALSE_POSITIVE' }),
        issue('accepted', { issueStatus: 'ACCEPTED' }),
        issue('removed', { resolution: 'REMOVED' }),
      ],
      hotspots: [
        {
          key: 'hs-open',
          component: 'proj:src/a.cs',
          line: 2,
          message: 'hs-open',
          vulnerabilityProbability: 'HIGH',
          securityCategory: 'sql-injection',
          status: 'TO_REVIEW',
        },
        {
          key: 'hs-reviewed',
          component: 'proj:src/a.cs',
          line: 3,
          message: 'hs-reviewed',
          vulnerabilityProbability: 'HIGH',
          securityCategory: 'sql-injection',
          status: 'REVIEWED',
          resolution: 'SAFE',
        },
      ],
    };

    const summary = parseReportAuto(JSON.stringify(sonarReport), 'sonarqube-issues.json');
    const titles = (summary?.findings ?? []).map((f) => f.title).sort();
    expect(titles).toEqual(['confirmed', 'hs-open', 'no-status-fields', 'open', 'reopened']);
    expect(summary?.counts.total).toBe(5);
  });
});
