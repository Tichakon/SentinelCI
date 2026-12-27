import { readFile } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import { templates, type Database } from '@scanner/db';
import { resolveSafeWorkspaceFile } from './workspace-files.js';

/** Pipeline YAML for a scan: its own override, else its template, else the repository's file. */
export async function loadPipelineYaml(
  db: Database,
  scan: { yamlOverride: string | null; templateId: string | null },
  workspaceDir: string,
): Promise<string> {
  if (scan.yamlOverride) {
    return scan.yamlOverride;
  }
  if (scan.templateId) {
    const [template] = await db
      .select({ yamlContent: templates.yamlContent })
      .from(templates)
      .where(eq(templates.id, scan.templateId))
      .limit(1);
    if (!template) {
      throw new Error(`Referenced template ${scan.templateId} was not found`);
    }
    return template.yamlContent;
  }
  const ciPath = resolveSafeWorkspaceFile(workspaceDir, '.gitlab-ci.yml');
  const content = ciPath ? await readFile(ciPath, 'utf8').catch(() => null) : null;
  if (content === null) {
    throw new Error('No template selected and .gitlab-ci.yml was not found in repository');
  }
  return content;
}
