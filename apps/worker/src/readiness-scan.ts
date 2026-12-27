import { execFile } from 'node:child_process';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  detectProjectReadiness,
  needsReadinessContent,
  type ReadinessReport,
  type RepoFileInput,
} from '@scanner/report-summary';

const execFileAsync = promisify(execFile);

const MAX_FILES = 500;
const MAX_FILE_BYTES = 256 * 1024;

/**
 * Checks which project files are missing or should not be committed. Lists files from the git
 * index, so files left out by the scan's ignore paths are known without being on disk.
 */
export async function analyzeWorkspaceReadiness(workspaceDir: string): Promise<ReadinessReport> {
  const { stdout } = await execFileAsync('git', ['ls-files', '-z', '-t'], {
    cwd: workspaceDir,
    timeout: 30_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  // Each entry is "<tag> <path>"; tag S means "skip worktree" (not checked out)
  const files = stdout
    .split('\0')
    .filter(Boolean)
    .map((entry) => ({ path: entry.slice(2), ignored: entry.startsWith('S') }));

  const depth = (path: string) => path.split('/').length;
  const wanted = files
    .filter((f) => !f.ignored && needsReadinessContent(f.path))
    .sort((a, b) => depth(a.path) - depth(b.path))
    .slice(0, MAX_FILES);

  const contents: RepoFileInput[] = [];
  for (const { path } of wanted) {
    try {
      const fullPath = join(workspaceDir, path);
      const stat = await lstat(fullPath);
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue;
      contents.push({ path, content: await readFile(fullPath, 'utf8') });
    } catch {
      // Skip unreadable file without failing the scan
    }
  }
  return detectProjectReadiness(files, contents);
}
