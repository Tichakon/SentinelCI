import { normalizeIgnorePaths } from '@scanner/pipeline-core';

export type IgnorePathsResult =
  | { ok: true; paths: string[] | null }
  | { ok: false; error: string };

/**
 * Validates user supplied "Ignore paths" for the API. Returns `paths: null` when the list is
 * empty so the database stores NULL (= clone everything) instead of an empty array.
 */
export function parseIgnorePaths(values: readonly string[]): IgnorePathsResult {
  try {
    const paths = normalizeIgnorePaths(values);
    return { ok: true, paths: paths.length > 0 ? paths : null };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Invalid ignore paths' };
  }
}
