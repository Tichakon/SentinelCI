import { readdir, realpath, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * Read-only access to the artifacts that the worker stores under
 * `ARTIFACTS_DIR/<scanId>/`. Layout written by the worker:
 *   - `reports/<relative path>`  -> artifacts declared in `.gitlab-ci.yml`
 *   - `logs/<job>.log`           -> internal job logs (never exposed here)
 *   - `dojo-manifest.json`       -> internal DefectDojo manifest (never exposed here)
 */

const MAX_LIST_ENTRIES = 1000;
const MAX_LIST_DEPTH = 10;
const SCAN_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;
const EXCLUDED_TOP_DIR = 'logs';
const EXCLUDED_TOP_FILE = 'dojo-manifest.json';
const EXCLUDED_TMP_PREFIX = '.sentinelci-tmp-';

const PREVIEW_CSP = [
  'sandbox',
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  'img-src data:',
  'font-src data:',
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const CONTENT_TYPES: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.sarif': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
};

export type ArtifactDisposition = 'download' | 'preview';

export interface ScanArtifactEntry {
  path: string;
  name: string;
  sizeBytes: number;
  contentType: string;
  previewable: boolean;
}

export type ResolveArtifactResult =
  | {
      ok: true;
      absolutePath: string;
      relativePath: string;
      name: string;
      sizeBytes: number;
      contentType: string;
    }
  | { ok: false; status: 400 | 404; error: string };

export function isSafeScanId(scanId: string): boolean {
  return SCAN_ID_PATTERN.test(scanId);
}

export function contentTypeForArtifact(name: string): string {
  return CONTENT_TYPES[extname(name).toLowerCase()] ?? 'application/octet-stream';
}

export function isPreviewableArtifact(name: string): boolean {
  const ext = extname(name).toLowerCase();
  return ext === '.html' || ext === '.htm';
}

/** Internal files that must never be listed or served, compared case-insensitively. */
function isExcludedRelativePath(segments: string[]): boolean {
  const first = segments[0]?.toLowerCase();
  if (first === EXCLUDED_TOP_DIR) {
    return true;
  }
  if (segments.length === 1 && first === EXCLUDED_TOP_FILE) {
    return true;
  }
  return segments.some((segment) => segment.toLowerCase().startsWith(EXCLUDED_TMP_PREFIX));
}

/**
 * Validates a client-supplied relative path. Returns normalized POSIX segments joined
 * with `/`, or `null` when the path is unsafe (absolute, drive-qualified, traversal,
 * NUL byte, empty segments, or trailing slash).
 */
export function normalizeArtifactRelativePath(rawPath: string): string | null {
  if (!rawPath || rawPath.includes('\0')) {
    return null;
  }
  if (rawPath.startsWith('/') || rawPath.startsWith('\\') || /^[a-zA-Z]:/.test(rawPath)) {
    return null;
  }
  const segments = rawPath.replaceAll('\\', '/').split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      return null;
    }
  }
  return segments.join('/');
}

function isWithinRoot(rootRealPath: string, candidatePath: string): boolean {
  const rel = relative(rootRealPath, candidatePath);
  if (rel === '') {
    return true;
  }
  return !rel.startsWith('..') && !isAbsolute(rel);
}

async function collectEntries(
  dirAbs: string,
  segments: string[],
  out: ScanArtifactEntry[],
  depth: number,
): Promise<void> {
  if (depth > MAX_LIST_DEPTH) {
    return;
  }
  let entries;
  try {
    entries = await readdir(dirAbs, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (out.length >= MAX_LIST_ENTRIES) {
      return;
    }
    // Symlinks are never listed: they may point outside the scan directory.
    if (entry.isSymbolicLink()) {
      continue;
    }
    const childSegments = [...segments, entry.name];
    if (isExcludedRelativePath(childSegments)) {
      continue;
    }
    const childAbs = join(dirAbs, entry.name);

    if (entry.isDirectory()) {
      await collectEntries(childAbs, childSegments, out, depth + 1);
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }

    const info = await stat(childAbs).catch(() => null);
    if (!info?.isFile()) {
      continue;
    }
    out.push({
      path: childSegments.join('/'),
      name: entry.name,
      sizeBytes: info.size,
      contentType: contentTypeForArtifact(entry.name),
      previewable: isPreviewableArtifact(entry.name),
    });
  }
}

export async function listScanArtifacts(
  artifactsRoot: string,
  scanId: string,
): Promise<ScanArtifactEntry[]> {
  if (!isSafeScanId(scanId)) {
    return [];
  }
  let scanReal: string;
  try {
    scanReal = await realpath(join(artifactsRoot, scanId));
  } catch {
    return [];
  }

  const items: ScanArtifactEntry[] = [];
  await collectEntries(scanReal, [], items, 0);
  items.sort((a, b) => a.path.localeCompare(b.path));
  return items;
}

export async function resolveScanArtifactFile(
  artifactsRoot: string,
  scanId: string,
  rawPath: string,
): Promise<ResolveArtifactResult> {
  const notFound: ResolveArtifactResult = { ok: false, status: 404, error: 'Artifact not found' };
  if (!isSafeScanId(scanId)) {
    return notFound;
  }

  const normalized = normalizeArtifactRelativePath(rawPath);
  if (normalized === null) {
    return { ok: false, status: 400, error: 'Invalid artifact path' };
  }
  const requestedSegments = normalized.split('/');
  if (isExcludedRelativePath(requestedSegments)) {
    return notFound;
  }

  let scanReal: string;
  try {
    scanReal = await realpath(join(artifactsRoot, scanId));
  } catch {
    return notFound;
  }

  let targetReal: string;
  try {
    targetReal = await realpath(resolve(scanReal, ...requestedSegments));
  } catch {
    return notFound;
  }

  if (!isWithinRoot(scanReal, targetReal)) {
    return { ok: false, status: 400, error: 'Artifact path is outside the scan directory' };
  }

  // Re-check exclusions on the resolved path so symlinks cannot alias internal files.
  const realSegments = relative(scanReal, targetReal).split(sep);
  if (realSegments.length === 0 || isExcludedRelativePath(realSegments)) {
    return notFound;
  }

  const info = await stat(targetReal).catch(() => null);
  if (!info?.isFile()) {
    return notFound;
  }

  const name = basename(targetReal);
  return {
    ok: true,
    absolutePath: targetReal,
    relativePath: realSegments.join('/'),
    name,
    sizeBytes: info.size,
    contentType: contentTypeForArtifact(name),
  };
}

function contentDisposition(name: string, mode: ArtifactDisposition): string {
  const type = mode === 'preview' ? 'inline' : 'attachment';
  // ASCII-only fallback: strip control chars, non-ASCII, quotes, backslashes and semicolons.
  const fallback = name.replace(/[^\x20-\x7e]|["\\;]/g, '_');
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

export function buildArtifactResponseHeaders(
  name: string,
  mode: ArtifactDisposition,
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': contentTypeForArtifact(name),
    'Content-Disposition': contentDisposition(name, mode),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  };
  if (mode === 'preview') {
    headers['Content-Security-Policy'] = PREVIEW_CSP;
  }
  return headers;
}
