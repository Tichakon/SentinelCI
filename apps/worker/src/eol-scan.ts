import { lstat, readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import {
  detectRepoEolFromFiles,
  type EolReport,
  type RepoFileInput,
} from '@scanner/report-summary';

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'vendor',
  '.venv',
  'venv',
  'dist',
  'build',
  '.next',
]);

const MAX_DEPTH = 4;
const MAX_FILES = 150;
const MAX_FILE_BYTES = 256 * 1024;

function isEolCandidateFilename(filename: string): boolean {
  const lower = filename.toLowerCase();
  if (
    lower === 'package.json' ||
    lower === '.nvmrc' ||
    lower === '.node-version' ||
    lower === 'pyproject.toml' ||
    lower === 'requirements.txt' ||
    lower === '.python-version' ||
    lower === 'runtime.txt' ||
    lower === 'go.mod' ||
    lower === 'composer.json' ||
    lower === 'pom.xml' ||
    lower === 'global.json' ||
    lower === 'directory.build.props' ||
    /\.(cs|fs|vb)proj$/.test(lower) ||
    lower === '.ruby-version' ||
    lower === 'gemfile' ||
    lower === 'dockerfile'
  ) {
    return true;
  }
  if (/^requirements[-_].+\.txt$/i.test(lower)) {
    return true;
  }
  if (lower.startsWith('dockerfile.') || lower.endsWith('.dockerfile')) {
    return true;
  }
  if (/^(docker-)?compose(\.[^.]+)?\.ya?ml$/i.test(lower)) {
    return true;
  }
  return false;
}

async function collectEolCandidateFiles(
  workspaceDir: string,
  currentDir: string,
  depth: number,
  out: RepoFileInput[],
): Promise<void> {
  if (depth > MAX_DEPTH || out.length >= MAX_FILES) return;

  let entries;
  try {
    entries = await readdir(currentDir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (out.length >= MAX_FILES) break;
    if (entry.isSymbolicLink()) continue;

    const fullPath = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      await collectEolCandidateFiles(workspaceDir, fullPath, depth + 1, out);
      continue;
    }

    if (!entry.isFile() || !isEolCandidateFilename(entry.name)) continue;

    try {
      const stat = await lstat(fullPath);
      if (stat.isSymbolicLink() || stat.size > MAX_FILE_BYTES) continue;
      const content = await readFile(fullPath, 'utf8');
      const relPath = relative(workspaceDir, fullPath).replace(/\\/g, '/');
      out.push({ path: relPath, content });
    } catch {
      // Skip unreadable file without failing the scan
    }
  }
}

export async function analyzeWorkspaceEol(
  workspaceDir: string,
  eosWarningDays = 180,
): Promise<EolReport> {
  const files: RepoFileInput[] = [];
  await collectEolCandidateFiles(workspaceDir, workspaceDir, 0, files);
  return detectRepoEolFromFiles(files, { eosWarningDays });
}
