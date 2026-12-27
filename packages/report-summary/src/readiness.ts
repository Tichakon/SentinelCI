import type { RepoFileInput } from './eol.js';

export type ReadinessRuleId = 'node-lockfile' | 'python-pinned' | 'env-file' | 'gitignore' | 'dockerignore';
export type ReadinessSeverity = 'important' | 'recommended';
export type ReadinessStatus = 'pass' | 'fail' | 'na';

export interface ReadinessCheck {
  id: ReadinessRuleId;
  severity: ReadinessSeverity;
  status: ReadinessStatus;
  /** Files with the problem (paths only, never contents), at most MAX_PATHS */
  paths: string[];
  pathCount: number;
}

export interface ReadinessReport {
  checkedAt: string;
  stacks: Array<'nodejs' | 'python' | 'docker'>;
  counts: { important: number; recommended: number; pass: number; na: number };
  checks: ReadinessCheck[];
}

/** A committed file. `ignored` marks files the scan was told not to check out. */
export interface ReadinessFile {
  path: string;
  ignored: boolean;
}

const MAX_PATHS = 20;
const NODE_LOCKFILES = [
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
];
const PYTHON_LOCKFILES = ['uv.lock', 'poetry.lock', 'pdm.lock', 'Pipfile.lock', 'pylock.toml'];
const VENDORED = /(^|\/)(node_modules|vendor|\.venv|venv|site-packages)\//;
const FIXTURES = /(^|\/)(fixtures|__fixtures__|testdata)\//;
const ENV_FILE = /(^|\/)\.env(\.[^/]+)?$/;
const ENV_EXAMPLE = /\.(example|sample|template|tmpl|dist|defaults?|schema|vault)(\.|$)/i;
const DOCKERFILE = /(^|\/)(dockerfile(\.[^/]+)?|[^/]+\.dockerfile)$/i;
const REQUIREMENTS = /(^|\/)(requirements[^/]*|requirements\/[^/]+)\.txt$/;

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const dirName = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const inDir = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

/** The directory itself, then each parent up to the repository root (`''`). */
function ancestors(dir: string): string[] {
  const out = [dir];
  while (dir) {
    dir = dirName(dir);
    out.push(dir);
  }
  return out;
}

const isDockerfile = (path: string) => DOCKERFILE.test(path) && !path.toLowerCase().endsWith('.dockerignore');
const isEnvFile = (path: string) => ENV_FILE.test(path) && !ENV_EXAMPLE.test(baseName(path));

/** Whether a rule reads the content of this file, not just its name. */
export function needsReadinessContent(path: string): boolean {
  if (VENDORED.test(path)) return false;
  return (
    ['package.json', 'pyproject.toml', 'Pipfile'].includes(baseName(path)) ||
    REQUIREMENTS.test(path) ||
    isEnvFile(path) ||
    isDockerfile(path)
  );
}

function parseObject(content: string | undefined): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(content ?? '');
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const hasKeys = (value: unknown) => !!value && typeof value === 'object' && Object.keys(value).length > 0;

/** Lines of a TOML table such as `project` or `tool.poetry.dependencies`, without comments. */
function tomlTable(content: string, name: string): string[] | null {
  let found: string[] | null = null;
  let active = false;
  for (const raw of content.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const header = /^\[([A-Za-z0-9_."'-]+)\]/.exec(line);
    if (header) {
      active = header[1] === name;
      if (active) found ??= [];
    } else if (active) {
      found!.push(line);
    }
  }
  return found;
}

function pyprojectHasDependencies(content: string): boolean {
  const project = (tomlTable(content, 'project') ?? []).join('\n');
  if (/^dependencies ?= ?\[\s*["']/m.test(project)) return true;
  return (tomlTable(content, 'tool.poetry.dependencies') ?? []).some((line) => !/^["']?python["']?[ =]/.test(line));
}

type PinState = 'none' | 'pinned' | 'unpinned';

/** Whether every package in a requirements file, and in the files it includes, has a fixed version. */
function requirementsState(
  path: string,
  contents: ReadonlyMap<string, string>,
  seen = new Set<string>(),
): PinState {
  const content = contents.get(path);
  if (content === undefined || seen.has(path)) return 'none';
  seen.add(path);

  let state: PinState = 'none';
  let constrained = false;
  for (const raw of content.replace(/\\\r?\n/g, ' ').split('\n')) {
    const line = raw.replace(/(^|\s)#.*/, '').trim();
    if (!line) continue;
    const option = /^(-r|--requirement|-c|--constraint)[ =]\s*(\S+)/.exec(line);
    if (option) {
      if (option[1] === '-c' || option[1] === '--constraint') {
        constrained = true;
        continue;
      }
      const parts: string[] = [];
      for (const part of inDir(dirName(path), option[2]!).split('/')) {
        if (part === '..') parts.pop();
        else if (part !== '.') parts.push(part);
      }
      const included = requirementsState(parts.join('/'), contents, seen);
      if (included === 'unpinned' || state === 'none') state = included;
      continue;
    }
    // Other options, URLs and local paths carry no version range
    if (/^[-./]/.test(line) || line.includes('://') || line.includes(' @ ')) continue;
    const spec = line.split(';', 1)[0]!.split(' --', 1)[0]!;
    if (!spec.includes('==') || spec.includes('*')) state = 'unpinned';
    else if (state === 'none') state = 'pinned';
  }
  return constrained && state === 'unpinned' ? 'pinned' : state;
}

/** True unless every assignment in the file is empty. An unread file counts as having values. */
function envHasValues(content: string | undefined): boolean {
  if (content === undefined) return true;
  return content.split('\n').some((raw) => {
    const line = raw.trim();
    const eq = line.indexOf('=');
    if (eq < 1 || line.startsWith('#')) return false;
    const value = line.slice(eq + 1).trim();
    return value !== '' && value !== '""' && value !== "''" && !value.startsWith('#');
  });
}

function dockerfileCopiesContext(content: string): boolean {
  return content.split('\n').some((raw) => {
    const line = raw.trim();
    return /^(COPY|ADD)\s/i.test(line) && !line.includes('--from=') && !line.includes('://');
  });
}

/**
 * Checks a repository for files it should or should not have. Reads names and a few small files
 * only; the report holds paths, never file contents.
 */
export function detectProjectReadiness(
  files: readonly ReadinessFile[],
  contentFiles: readonly RepoFileInput[],
  now = new Date(),
): ReadinessReport {
  // Lockfiles count even when the scan ignores them: they are still committed
  const committed = new Set(files.map((f) => f.path));
  const contents = new Map(contentFiles.map((f) => [f.path, f.content]));
  const subjects = files
    .filter((f) => !f.ignored && !VENDORED.test(f.path))
    .map((f) => f.path)
    .sort();
  const hasAny = (dir: string, names: string[]) => names.some((name) => committed.has(inDir(dir, name)));

  const checks: ReadinessCheck[] = [];
  const add = (id: ReadinessRuleId, severity: ReadinessSeverity, applicable: boolean, bad: string[]) =>
    checks.push({
      id,
      severity,
      status: !applicable ? 'na' : bad.length > 0 ? 'fail' : 'pass',
      paths: bad.slice(0, MAX_PATHS),
      pathCount: bad.length,
    });

  const nodePackages = subjects.filter((path) => {
    if (baseName(path) !== 'package.json' || FIXTURES.test(path)) return false;
    const pkg = parseObject(contents.get(path));
    return !!pkg && [pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies].some(hasKeys);
  });
  const isNodeWorkspaceRoot = (dir: string) =>
    committed.has(inDir(dir, 'pnpm-workspace.yaml')) ||
    hasKeys(parseObject(contents.get(inDir(dir, 'package.json')))?.workspaces);
  add(
    'node-lockfile',
    'important',
    nodePackages.length > 0,
    nodePackages.filter((path) => {
      const own = dirName(path);
      return !ancestors(own).some((dir) => hasAny(dir, NODE_LOCKFILES) && (dir === own || isNodeWorkspaceRoot(dir)));
    }),
  );

  // One entry per Python project directory: the file that should have fixed versions
  const pythonProjects: Array<{ path: string; ok: boolean }> = [];
  for (const path of subjects) {
    const name = baseName(path);
    if (!['requirements.txt', 'pyproject.toml', 'Pipfile'].includes(name) || FIXTURES.test(path)) continue;
    const content = contents.get(path);
    if (content === undefined) continue;
    const own = dirName(path);
    const locked = ancestors(own).some(
      (dir) =>
        hasAny(dir, PYTHON_LOCKFILES) &&
        (dir === own || tomlTable(contents.get(inDir(dir, 'pyproject.toml')) ?? '', 'tool.uv.workspace') !== null),
    );
    const requirements = requirementsState(inDir(own, 'requirements.txt'), contents);
    if (name === 'requirements.txt') {
      if (requirements !== 'none') pythonProjects.push({ path, ok: locked || requirements === 'pinned' });
    } else if (name === 'Pipfile' ? !!tomlTable(content, 'packages')?.length : pyprojectHasDependencies(content)) {
      // An unpinned requirements.txt next to it is already reported on its own
      pythonProjects.push({ path, ok: locked || requirements !== 'none' });
    }
  }
  add(
    'python-pinned',
    'important',
    pythonProjects.length > 0,
    pythonProjects.filter((p) => !p.ok).map((p) => p.path),
  );

  add(
    'env-file',
    'important',
    true,
    subjects.filter((path) => isEnvFile(path) && envHasValues(contents.get(path))),
  );

  add('gitignore', 'recommended', true, committed.has('.gitignore') ? [] : ['.gitignore']);

  const dockerfiles = subjects.filter(isDockerfile);
  const copying = dockerfiles.filter((path) => dockerfileCopiesContext(contents.get(path) ?? ''));
  add(
    'dockerignore',
    'recommended',
    copying.length > 0,
    copying.filter(
      (path) =>
        !committed.has(`${path}.dockerignore`) && !ancestors(dirName(path)).some((dir) => hasAny(dir, ['.dockerignore'])),
    ),
  );

  const failed = (severity: ReadinessSeverity) =>
    checks.filter((c) => c.status === 'fail' && c.severity === severity).length;
  return {
    checkedAt: now.toISOString(),
    stacks: [
      ...(nodePackages.length > 0 ? (['nodejs'] as const) : []),
      ...(pythonProjects.length > 0 ? (['python'] as const) : []),
      ...(dockerfiles.length > 0 ? (['docker'] as const) : []),
    ],
    counts: {
      important: failed('important'),
      recommended: failed('recommended'),
      pass: checks.filter((c) => c.status === 'pass').length,
      na: checks.filter((c) => c.status === 'na').length,
    },
    checks,
  };
}
