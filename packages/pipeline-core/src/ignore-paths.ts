/**
 * "Ignore paths": repository paths that are not checked out into the scan workspace
 * (git sparse-checkout, non-cone mode). Used for files that cannot be checked out on Linux,
 * e.g. names longer than 255 bytes, or content the team does not want scanned.
 *
 * Input comes from users (API / UI), and the result is written into `.git/info/sparse-checkout`
 * by the worker, so it is validated strictly and never passed to git as a command-line argument.
 */

export const MAX_IGNORE_PATHS = 50;
export const MAX_IGNORE_PATH_LENGTH = 300;

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function fail(entry: string, reason: string): never {
  const shown = entry.length > 60 ? `${entry.slice(0, 60)}…` : entry;
  throw new Error(`Invalid ignore path "${shown.replace(CONTROL_CHARS, '?')}": ${reason}`);
}

function isPureWildcardSegment(segment: string): boolean {
  const withoutGlobs = segment.replace(/\[[^\]]*\]/g, '').replace(/[*?]+/g, '');
  return withoutGlobs.length === 0;
}

/**
 * Normalizes user supplied ignore paths: trims, drops leading `./` or `/`,
 * de-duplicates, and rejects anything unsafe. Throws an Error with a user-facing message.
 */
export function normalizeIgnorePaths(raw: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();

  for (const original of raw) {
    const rawTrimmed = original.trim();
    if (!rawTrimmed) {
      continue;
    }
    if (CONTROL_CHARS.test(rawTrimmed)) {
      fail(rawTrimmed, 'control characters are not allowed');
    }
    if (rawTrimmed.includes('\\')) {
      fail(rawTrimmed, 'use "/" as the path separator');
    }
    if (rawTrimmed.startsWith('#') || rawTrimmed.startsWith('!')) {
      fail(rawTrimmed, 'must not start with "#" or "!"');
    }

    let entry = rawTrimmed;
    let prev = '';
    while (entry !== prev) {
      prev = entry;
      entry = entry.replace(/^\/+/, '');
      if (entry.startsWith('./')) {
        entry = entry.slice(2);
      }
    }

    if (!entry || entry === '.') {
      fail(rawTrimmed, 'would exclude the whole repository');
    }
    if (entry.startsWith('#') || entry.startsWith('!')) {
      fail(rawTrimmed, 'must not start with "#" or "!"');
    }
    if (entry.length > MAX_IGNORE_PATH_LENGTH) {
      fail(entry, `longer than ${MAX_IGNORE_PATH_LENGTH} characters`);
    }

    const body = entry.endsWith('/') ? entry.slice(0, -1) : entry;
    if (!body) {
      fail(rawTrimmed, 'would exclude the whole repository');
    }

    const segments = body.split('/');
    if (segments.some((seg) => seg.length === 0)) {
      fail(entry, 'empty path segments ("//") are not allowed');
    }
    if (segments.includes('..')) {
      fail(entry, '".." is not allowed');
    }
    if (segments.includes('.')) {
      fail(entry, '"." segment is not allowed');
    }
    if (segments.some((seg) => seg.toLowerCase() === '.git')) {
      fail(entry, '".git" cannot be ignored');
    }
    if (segments.every(isPureWildcardSegment)) {
      fail(rawTrimmed, 'would exclude the whole repository');
    }

    if (!seen.has(entry)) {
      seen.add(entry);
      result.push(entry);
    }
  }

  if (result.length > MAX_IGNORE_PATHS) {
    throw new Error(`Too many ignore paths: at most ${MAX_IGNORE_PATHS} are allowed`);
  }
  return result;
}

/**
 * Builds the content of `.git/info/sparse-checkout` (non-cone mode, gitignore-style):
 * include everything, then exclude each ignore path. A pattern that has a "/" before its last
 * character is anchored at the repository root (as in .gitignore); others match at any depth.
 * `paths` must already be normalized with {@link normalizeIgnorePaths}.
 */
export function buildSparseCheckoutContent(paths: readonly string[]): string {
  const lines = ['/*'];
  for (const entry of paths) {
    const body = entry.endsWith('/') ? entry.slice(0, -1) : entry;
    const anchored = body.includes('/');
    lines.push(`!${anchored ? '/' : ''}${entry}`);
  }
  return `${lines.join('\n')}\n`;
}
