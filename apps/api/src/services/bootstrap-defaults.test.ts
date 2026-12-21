import { describe, expect, it, vi } from 'vitest';
import { parseGitLabCI, validatePipelinePolicy } from '@scanner/pipeline-core';
import { validateEgressAllowlist } from './egress-allowlist.js';
import {
  DEFAULT_EGRESS_ALLOWLIST,
  DEFAULT_IMAGE_ALLOWLIST,
  DEFAULT_PIPELINE_YAML,
  DEFAULT_TEMPLATE_FOLDER,
  DEFAULT_TEMPLATE_NAME,
  seedDefaultSystemData,
} from './bootstrap-defaults.js';

function createMockDb(options: { policyAlreadyExists: boolean; existingTemplateCount?: number }) {
  const insertedPolicies: unknown[] = [];
  const insertedTemplates: unknown[] = [];

  const db = {
    insert: vi.fn((table: unknown) => {
      const isPolicy = insertedPolicies.length === 0 && table !== undefined;
      void isPolicy;
      return {
        values: vi.fn((vals: Record<string, unknown>) => {
          if ('imageAllowlist' in vals) {
            return {
              onConflictDoNothing: vi.fn(() => ({
                returning: vi.fn(async () => {
                  if (options.policyAlreadyExists) return [];
                  insertedPolicies.push(vals);
                  return [{ id: 'policy-1', ...vals }];
                }),
              })),
            };
          }
          insertedTemplates.push(vals);
          return {
            returning: vi.fn(async () => [{ id: 'template-1', ...vals }]),
          };
        }),
      };
    }),
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        limit: vi.fn(async () =>
          (options.existingTemplateCount ?? 0) > 0 ? [{ id: 'existing-tpl' }] : [],
        ),
      })),
    })),
  };

  return { db, insertedPolicies, insertedTemplates };
}

describe('bootstrap-defaults constants', () => {
  it('parses DEFAULT_PIPELINE_YAML and passes policy validation with DEFAULT_IMAGE_ALLOWLIST', () => {
    const pipeline = parseGitLabCI(DEFAULT_PIPELINE_YAML);
    expect(pipeline.stages).toEqual(['sast', 'sca', 'secrets', 'scan', 'report']);
    expect(pipeline.jobs.map((j) => j.name)).toEqual([
      'semgrep-sast',
      'trivy-fs',
      'gitleaks-secrets',
      'gitleaks-html',
      'sonarqube-scan',
      'sonarqube-export',
    ]);

    const policyResult = validatePipelinePolicy(pipeline, {
      imageAllowlist: [...DEFAULT_IMAGE_ALLOWLIST],
      maxJobTimeoutSec: 3600,
      allowPrivileged: false,
    });
    expect(policyResult.violations).toEqual([]);
    expect(policyResult.allowed).toBe(true);
  });

  it('has valid DEFAULT_EGRESS_ALLOWLIST domains', () => {
    const res = validateEgressAllowlist(DEFAULT_EGRESS_ALLOWLIST);
    expect(res).toEqual({
      ok: true,
      domains: ['.semgrep.dev', 'mirror.gcr.io'],
    });
  });

  it('includes all required default image allowlist entries', () => {
    expect(DEFAULT_IMAGE_ALLOWLIST).toEqual([
      'returntocorp/semgrep:*',
      'aquasec/trivy:*',
      'zricethezav/gitleaks:*',
      'sonarsource/sonar-scanner-cli:*',
      'python:3.12-alpine',
    ]);
  });
});

describe('seedDefaultSystemData', () => {
  it('seeds default policy and default template on a fresh database', async () => {
    const { db, insertedPolicies, insertedTemplates } = createMockDb({
      policyAlreadyExists: false,
      existingTemplateCount: 0,
    });

    const result = await seedDefaultSystemData(db as never);
    expect(result).toEqual({ policySeeded: true, templateSeeded: true });
    expect(insertedPolicies).toHaveLength(1);
    expect(insertedPolicies[0]).toMatchObject({
      key: 'default',
      imageAllowlist: [...DEFAULT_IMAGE_ALLOWLIST],
      egressAllowlist: [...DEFAULT_EGRESS_ALLOWLIST],
    });
    expect(insertedTemplates).toHaveLength(1);
    expect(insertedTemplates[0]).toMatchObject({
      folderPath: DEFAULT_TEMPLATE_FOLDER,
      name: DEFAULT_TEMPLATE_NAME,
      yamlContent: DEFAULT_PIPELINE_YAML,
    });
  });

  it('does not overwrite existing policy or recreate deleted templates on restart', async () => {
    const { db, insertedPolicies, insertedTemplates } = createMockDb({
      policyAlreadyExists: true,
      existingTemplateCount: 0,
    });

    const result = await seedDefaultSystemData(db as never);
    expect(result).toEqual({ policySeeded: false, templateSeeded: false });
    expect(insertedPolicies).toHaveLength(0);
    expect(insertedTemplates).toHaveLength(0);
  });

  it('seeds policy without duplicating template when templates already exist', async () => {
    const { db, insertedPolicies, insertedTemplates } = createMockDb({
      policyAlreadyExists: false,
      existingTemplateCount: 2,
    });

    const result = await seedDefaultSystemData(db as never);
    expect(result).toEqual({ policySeeded: true, templateSeeded: false });
    expect(insertedPolicies).toHaveLength(1);
    expect(insertedTemplates).toHaveLength(0);
  });
});
