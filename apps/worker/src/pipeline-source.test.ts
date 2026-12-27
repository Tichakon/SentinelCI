import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { templates, type Database } from '@scanner/db';
import { createTestDb } from '@scanner/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadPipelineYaml } from './pipeline-source.js';

let db: Database;
let close: () => Promise<void>;
let withCi: string;
let empty: string;
let templateId: string;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  withCi = await mkdtemp(join(tmpdir(), 'ci-'));
  empty = await mkdtemp(join(tmpdir(), 'empty-'));
  await writeFile(join(withCi, '.gitlab-ci.yml'), 'from-repo');
  const [row] = await db
    .insert(templates)
    .values({ folderPath: '/', name: 't.yml', yamlContent: 'from-template' })
    .returning();
  templateId = row!.id;
}, 30_000);
afterAll(async () => {
  await close();
  await Promise.all([withCi, empty].map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('loadPipelineYaml', () => {
  it('prefers the override, then the template, then the repository', async () => {
    const load = (yamlOverride: string | null, id: string | null) =>
      loadPipelineYaml(db, { yamlOverride, templateId: id }, withCi);
    expect(await load('from-override', templateId)).toBe('from-override');
    expect(await load('from-override', null)).toBe('from-override');
    expect(await load(null, templateId)).toBe('from-template');
    expect(await load(null, null)).toBe('from-repo');
  });

  it('fails clearly when there is no pipeline', async () => {
    const missing = '00000000-0000-4000-8000-000000000000';
    await expect(loadPipelineYaml(db, { yamlOverride: null, templateId: null }, empty)).rejects.toThrow(
      /\.gitlab-ci\.yml was not found/,
    );
    await expect(
      loadPipelineYaml(db, { yamlOverride: null, templateId: missing }, withCi),
    ).rejects.toThrow(/was not found/);
  });
});
