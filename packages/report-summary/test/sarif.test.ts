import { describe, expect, it } from 'vitest';
import { parseSarifSummary } from '../src/sarif.js';

describe('parseSarifSummary', () => {
  it('parses SARIF 2.1.0 results, maps severities, and extracts locations', () => {
    const sarif = {
      version: '2.1.0',
      runs: [
        {
          tool: {
            driver: {
              name: 'CodeQL',
              rules: [
                {
                  id: 'js/sql-injection',
                  shortDescription: { text: 'SQL Injection' },
                  fullDescription: { text: 'Unsanitized user input flows into SQL query.' },
                  properties: { 'security-severity': '9.8' },
                },
                {
                  id: 'js/unused-var',
                  defaultConfiguration: { level: 'note' },
                },
              ],
            },
          },
          results: [
            {
              ruleId: 'js/sql-injection',
              level: 'error',
              message: { text: 'Database query depends on user-provided value.' },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: 'src/db/users.ts' },
                    region: { startLine: 42 },
                  },
                },
              ],
            },
            {
              ruleId: 'js/xss',
              level: 'error',
              message: { text: 'Cross-site scripting vulnerability.' },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: 'src/ui/render.ts' },
                    region: { startLine: 18 },
                  },
                },
              ],
            },
            {
              ruleId: 'js/weak-crypto',
              level: 'warning',
              message: { text: 'Use of weak hashing algorithm MD5.' },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: 'src/auth/hash.ts' },
                    region: { startLine: 7 },
                  },
                },
              ],
            },
            {
              ruleId: 'js/unused-var',
              message: { text: 'Variable is declared but never used.' },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: 'src/utils/helpers.ts' },
                    region: { startLine: 100 },
                  },
                },
              ],
            },
            {
              ruleId: 'js/info-only',
              level: 'none',
              message: { text: 'Informational notice.' },
            },
          ],
        },
      ],
    };

    const summary = parseSarifSummary(JSON.stringify(sarif));

    expect(summary.defectDojoScanType).toBe('SARIF');
    expect(summary.tool).toBe('CodeQL');
    expect(summary.counts).toEqual({
      critical: 1,
      high: 1,
      medium: 1,
      low: 1,
      info: 1,
      total: 5,
    });

    expect(summary.findings[0]).toEqual({
      tool: 'CodeQL',
      severity: 'critical',
      title: 'Database query depends on user-provided value.',
      filePath: 'src/db/users.ts',
      line: 42,
      ruleId: 'js/sql-injection',
      description: 'Unsanitized user input flows into SQL query.',
    });

    expect(summary.findings[1]).toMatchObject({
      tool: 'CodeQL',
      severity: 'high',
      ruleId: 'js/xss',
      filePath: 'src/ui/render.ts',
      line: 18,
    });

    expect(summary.findings[2]).toMatchObject({
      severity: 'medium',
      ruleId: 'js/weak-crypto',
      filePath: 'src/auth/hash.ts',
      line: 7,
    });

    expect(summary.findings[3]).toMatchObject({
      severity: 'low',
      ruleId: 'js/unused-var',
    });

    expect(summary.findings[4]).toMatchObject({
      severity: 'info',
      ruleId: 'js/info-only',
    });
  });

  it('elevates result-level numeric properties.security-severity >= 9.0 to critical', () => {
    const sarif = {
      version: '2.1.0',
      runs: [
        {
          tool: { driver: { name: 'Semgrep' } },
          results: [
            {
              ruleId: 'rce-eval',
              level: 'error',
              message: { text: 'Remote code execution via eval' },
              properties: { 'security-severity': 9.1 },
            },
          ],
        },
      ],
    };

    const summary = parseSarifSummary(JSON.stringify(sarif));
    expect(summary.findings[0]?.severity).toBe('critical');
    expect(summary.counts.critical).toBe(1);
    expect(summary.counts.total).toBe(1);
  });

  it('handles empty runs/results cleanly', () => {
    const sarif = {
      version: '2.1.0',
      runs: [
        {
          tool: { driver: { name: 'Trivy' } },
          results: [],
        },
      ],
    };

    const summary = parseSarifSummary(JSON.stringify(sarif));
    expect(summary.defectDojoScanType).toBe('SARIF');
    expect(summary.tool).toBe('Trivy');
    expect(summary.counts).toEqual({
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
      info: 0,
      total: 0,
    });
    expect(summary.findings).toEqual([]);
  });

  it('throws on invalid JSON or non-SARIF objects', () => {
    expect(() => parseSarifSummary('{invalid json')).toThrow();
    expect(() => parseSarifSummary('[]')).toThrow();
    expect(() => parseSarifSummary(JSON.stringify({ version: '2.1.0' }))).toThrow();
  });

  it('handles non-string level, driver.name, and message.text defensively without throwing', () => {
    const malformedSarif = {
      version: '2.1.0',
      runs: [
        {
          tool: {
            driver: {
              name: 12345,
              rules: [
                {
                  id: 'rule-1',
                  shortDescription: { text: 999 },
                  fullDescription: { text: { nested: true } },
                  defaultConfiguration: { level: 42 },
                },
              ],
            },
          },
          results: [
            {
              ruleId: 'rule-1',
              level: 100,
              message: { text: 12345 },
              locations: 'not-an-array',
            },
            {
              ruleId: 'rule-2',
              level: 'warning',
              message: { text: 'Valid finding still preserved' },
            },
          ],
        },
      ],
    };

    const summary = parseSarifSummary(JSON.stringify(malformedSarif));
    expect(summary.tool).toBe('SARIF');
    expect(summary.counts.total).toBe(2);
    expect(summary.findings[0]).toMatchObject({
      tool: 'SARIF',
      severity: 'info',
      title: 'rule-1',
      ruleId: 'rule-1',
    });
    expect(summary.findings[1]).toMatchObject({
      tool: 'SARIF',
      severity: 'medium',
      title: 'Valid finding still preserved',
      ruleId: 'rule-2',
    });
  });
});
