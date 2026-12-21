import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';

function isStrictlyInsideRoot(root: string, target: string): boolean {
  const rel = relative(root, target);
  return (
    rel.length > 0 &&
    rel !== '..' &&
    !rel.startsWith(`..${sep}`) &&
    !isAbsolute(rel)
  );
}

/**
 * Resolves a workspace-relative path to its canonical real path on disk,
 * rejecting path traversal, NUL bytes, non-regular files, and any symlink
 * (file or parent directory) whose target escapes `workspaceDir`.
 */
export function resolveSafeWorkspaceFile(
  workspaceDir: string,
  localPath: string,
): string | null {
  const trimmed = localPath.trim().replace(/^\/+/, '');
  if (!trimmed || trimmed.includes('\0')) {
    return null;
  }

  let realRoot: string;
  try {
    realRoot = realpathSync(resolve(workspaceDir));
  } catch {
    return null;
  }

  const candidatePath = resolve(realRoot, trimmed);
  if (!isStrictlyInsideRoot(realRoot, candidatePath)) {
    return null;
  }

  let realTarget: string;
  try {
    realTarget = realpathSync(candidatePath);
  } catch {
    return null;
  }

  if (!isStrictlyInsideRoot(realRoot, realTarget)) {
    return null;
  }

  try {
    if (!statSync(realTarget).isFile()) {
      return null;
    }
  } catch {
    return null;
  }

  return realTarget;
}

export function createSafeLocalFileResolver(
  workspaceDir: string,
): (localPath: string) => string | null {
  return (localPath: string): string | null => {
    const safePath = resolveSafeWorkspaceFile(workspaceDir, localPath);
    if (!safePath) {
      return null;
    }
    try {
      return readFileSync(safePath, 'utf8');
    } catch {
      return null;
    }
  };
}
