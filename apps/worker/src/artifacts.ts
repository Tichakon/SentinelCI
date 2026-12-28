import { randomBytes } from 'node:crypto';
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import {
  computeSeverityCounts,
  parseReportAuto,
  type NormalizedFinding,
  type SeverityCounts,
} from '@scanner/report-summary';

const MAX_REPORT_PARSE_BYTES = 20 * 1024 * 1024; // 20 MB
const ATOMIC_TMP_PREFIX = '.sentinelci-tmp-';

async function copyFileAtomic(sourcePath: string, targetPath: string): Promise<void> {
  const dir = dirname(targetPath);
  const tmpPath = join(dir, `${ATOMIC_TMP_PREFIX}${randomBytes(8).toString('hex')}`);
  try {
    await copyFile(sourcePath, tmpPath);
    await rename(tmpPath, targetPath);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

async function writeFileAtomic(targetPath: string, content: string): Promise<void> {
  const dir = dirname(targetPath);
  const tmpPath = join(dir, `${ATOMIC_TMP_PREFIX}${randomBytes(8).toString('hex')}`);
  try {
    await writeFile(tmpPath, content, 'utf8');
    await rename(tmpPath, targetPath);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

interface PerArtifactRecord {
  files: string[];
  findings: NormalizedFinding[];
  dojoItems: DojoImportItem[];
  tools: string[];
}

export interface DojoImportItem {
  filePath: string;
  relativePath: string;
  scanType: string;
  tool: string;
}

export interface ExtractedArtifactsResult {
  files: string[];
  findings: NormalizedFinding[];
  counts: SeverityCounts;
  dojoItems: DojoImportItem[];
  /** Tools whose report could be read, also when it lists no findings. */
  tools: string[];
}

function isWithinRoot(rootRealPath: string, candidatePath: string): boolean {
  const rel = relative(rootRealPath, candidatePath);
  if (rel === '') {
    return true;
  }
  return !rel.startsWith('..') && !isAbsolute(rel);
}

function hasPathTraversal(rawPath: string): boolean {
  if (!rawPath || rawPath.includes('\0')) {
    return true;
  }
  if (isAbsolute(rawPath) || /^[a-zA-Z]:[\\/]/.test(rawPath)) {
    return true;
  }
  const normalized = rawPath.replaceAll('\\', '/');
  const segments = normalized.split('/');
  return segments.some((segment) => segment === '..');
}

function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replaceAll('\\', '/').replace(/^\.\//, '');
  let regex = '^';
  let i = 0;

  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regex += '(?:.*/)?';
          i += 3;
        } else {
          regex += '.*';
          i += 2;
        }
      } else {
        regex += '[^/]*';
        i += 1;
      }
    } else if (ch === '?') {
      regex += '[^/]';
      i += 1;
    } else {
      regex += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
      i += 1;
    }
  }

  regex += '$';
  return new RegExp(regex);
}

async function collectFilesUnderDirectory(
  workspaceRealPath: string,
  dirPath: string,
  out: Set<string>,
  visitedDirs: Set<string> = new Set(),
): Promise<void> {
  let dirRealPath: string;
  try {
    dirRealPath = await realpath(dirPath);
  } catch {
    return;
  }

  if (!isWithinRoot(workspaceRealPath, dirRealPath)) {
    return;
  }

  if (visitedDirs.has(dirRealPath)) {
    return;
  }
  visitedDirs.add(dirRealPath);

  const entries = await readdir(dirRealPath, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.git') {
      continue;
    }
    const entryPath = join(dirRealPath, entry.name);
    let statInfo;
    try {
      statInfo = await lstat(entryPath);
    } catch {
      continue;
    }

    if (statInfo.isSymbolicLink()) {
      let targetReal: string;
      try {
        targetReal = await realpath(entryPath);
      } catch {
        continue;
      }
      if (!isWithinRoot(workspaceRealPath, targetReal)) {
        continue;
      }
      const targetStat = await lstat(targetReal).catch(() => null);
      if (targetStat?.isFile()) {
        out.add(targetReal);
      } else if (targetStat?.isDirectory()) {
        await collectFilesUnderDirectory(workspaceRealPath, targetReal, out, visitedDirs);
      }
      continue;
    }

    if (statInfo.isDirectory()) {
      await collectFilesUnderDirectory(workspaceRealPath, entryPath, out, visitedDirs);
    } else if (statInfo.isFile()) {
      out.add(entryPath);
    }
  }
}

async function resolveSafeArtifactCandidates(
  workspaceRealPath: string,
  artifactPaths: string[],
): Promise<string[]> {
  const matchedFiles = new Set<string>();
  const globPatterns: RegExp[] = [];

  for (const rawPattern of artifactPaths) {
    const trimmed = rawPattern.trim();
    if (!trimmed || hasPathTraversal(trimmed)) {
      continue;
    }

    if (trimmed.includes('*') || trimmed.includes('?')) {
      globPatterns.push(globToRegExp(trimmed));
      continue;
    }

    const candidate = resolve(workspaceRealPath, trimmed);
    if (!isWithinRoot(workspaceRealPath, candidate)) {
      continue;
    }

    let candidateReal: string;
    try {
      candidateReal = await realpath(candidate);
    } catch {
      continue;
    }

    if (!isWithinRoot(workspaceRealPath, candidateReal)) {
      continue;
    }

    const statInfo = await lstat(candidateReal).catch(() => null);
    if (!statInfo) {
      continue;
    }

    if (statInfo.isFile()) {
      matchedFiles.add(candidateReal);
    } else if (statInfo.isDirectory()) {
      await collectFilesUnderDirectory(
        workspaceRealPath,
        candidateReal,
        matchedFiles,
      );
    }
  }

  if (globPatterns.length > 0) {
    const allWorkspaceFiles = new Set<string>();
    await collectFilesUnderDirectory(
      workspaceRealPath,
      workspaceRealPath,
      allWorkspaceFiles,
    );

    for (const filePath of allWorkspaceFiles) {
      const relPosix = relative(workspaceRealPath, filePath)
        .split(sep)
        .join('/');
      if (globPatterns.some((pattern) => pattern.test(relPosix))) {
        matchedFiles.add(filePath);
      }
    }
  }

  return Array.from(matchedFiles);
}

export class ScanArtifactCollector {
  private readonly recordsByTarget = new Map<string, PerArtifactRecord>();

  async extract(
    workspaceDir: string,
    artifactPaths: string[],
    destDir: string,
  ): Promise<ExtractedArtifactsResult> {
    await mkdir(destDir, { recursive: true });

    const workspaceRealPath = await realpath(workspaceDir);
    const destRealPath = await realpath(destDir);

    const safeSources = await resolveSafeArtifactCandidates(
      workspaceRealPath,
      artifactPaths,
    );

    const files: string[] = [];
    const findings: NormalizedFinding[] = [];
    const dojoItems: DojoImportItem[] = [];
    const tools: string[] = [];

    for (const sourceRealPath of safeSources) {
      if (!isWithinRoot(workspaceRealPath, sourceRealPath)) {
        continue;
      }

      const relPath = relative(workspaceRealPath, sourceRealPath);
      if (!relPath || relPath.startsWith('..') || isAbsolute(relPath)) {
        continue;
      }

      const targetPath = resolve(destRealPath, relPath);
      if (!isWithinRoot(destRealPath, targetPath)) {
        continue;
      }

      await mkdir(dirname(targetPath), { recursive: true });
      await copyFileAtomic(sourceRealPath, targetPath);

      const entryFiles: string[] = [targetPath];
      const entryFindings: NormalizedFinding[] = [];
      const entryDojoItems: DojoImportItem[] = [];
      const entryTools: string[] = [];

      const fileStat = await lstat(targetPath).catch(() => null);
      if (fileStat && fileStat.size <= MAX_REPORT_PARSE_BYTES) {
        try {
          const rawContent = await readFile(targetPath, 'utf8');
          const parsed = parseReportAuto(rawContent, basename(targetPath));
          if (parsed) {
            entryFindings.push(...parsed.findings);
            entryTools.push(...(parsed.tools ?? [parsed.tool]));
            if (parsed.dojoGenericJson) {
              // Source format has no fitting DefectDojo parser: upload a generated Generic Findings
              // file (kept next to the original artifact) instead of the raw report.
              const genericTarget = resolve(
                dirname(targetPath),
                `${basename(targetPath, extname(targetPath))}.dojo-generic.json`,
              );
              if (isWithinRoot(destRealPath, genericTarget)) {
                await writeFileAtomic(genericTarget, parsed.dojoGenericJson);
                entryFiles.push(genericTarget);
                entryDojoItems.push({
                  filePath: genericTarget,
                  relativePath: relative(destRealPath, genericTarget).split(sep).join('/'),
                  scanType: parsed.defectDojoScanType,
                  tool: parsed.tool,
                });
              }
            } else if (parsed.dojoUploadJson && parsed.defectDojoScanType) {
              // Source format needs normalization before uploading to DefectDojo (e.g. Semgrep
              // reports emitted without login where every fingerprint is "requires login").
              // Keep the original artifact untouched for user download.
              const suffix = parsed.dojoUploadSuffix ?? '.dojo-normalized.json';
              const normalizedTarget = resolve(
                dirname(targetPath),
                `${basename(targetPath, extname(targetPath))}${suffix}`,
              );
              if (isWithinRoot(destRealPath, normalizedTarget)) {
                await writeFileAtomic(normalizedTarget, parsed.dojoUploadJson);
                entryFiles.push(normalizedTarget);
                entryDojoItems.push({
                  filePath: normalizedTarget,
                  relativePath: relative(destRealPath, normalizedTarget).split(sep).join('/'),
                  scanType: parsed.defectDojoScanType,
                  tool: parsed.tool,
                });
              }
            } else if (parsed.defectDojoScanType) {
              entryDojoItems.push({
                filePath: targetPath,
                relativePath: relPath.split(sep).join('/'),
                scanType: parsed.defectDojoScanType,
                tool: parsed.tool,
              });
            }
          }
        } catch {
          // Non-UTF8 or non-report artifact; keep copied file but skip parsing
        }
      }

      this.recordsByTarget.set(targetPath, {
        files: entryFiles,
        findings: entryFindings,
        dojoItems: entryDojoItems,
        tools: entryTools,
      });

      files.push(...entryFiles);
      findings.push(...entryFindings);
      dojoItems.push(...entryDojoItems);
      tools.push(...entryTools);
    }

    return {
      files,
      findings,
      counts: computeSeverityCounts(findings),
      dojoItems,
      tools: [...tools].sort(),
    };
  }

  getSummary(): ExtractedArtifactsResult {
    const fileSet = new Set<string>();
    const findings: NormalizedFinding[] = [];
    const dojoItems: DojoImportItem[] = [];
    const tools: string[] = [];

    for (const record of this.recordsByTarget.values()) {
      for (const file of record.files) {
        fileSet.add(file);
      }
      findings.push(...record.findings);
      dojoItems.push(...record.dojoItems);
      tools.push(...record.tools);
    }

    return {
      files: Array.from(fileSet),
      findings,
      counts: computeSeverityCounts(findings),
      dojoItems,
      tools: [...tools].sort(),
    };
  }
}

export async function extractSafeArtifacts(
  workspaceDir: string,
  artifactPaths: string[],
  destDir: string,
): Promise<ExtractedArtifactsResult> {
  const collector = new ScanArtifactCollector();
  return collector.extract(workspaceDir, artifactPaths, destDir);
}
