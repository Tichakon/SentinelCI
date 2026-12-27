import { describe, expect, it } from 'vitest';
import { detectProjectReadiness, needsReadinessContent, type ReadinessRuleId } from './readiness.js';

/** Files as `path: content`; prefix a path with `!` for one excluded by the scan's ignore paths. */
function check(files: Record<string, string>) {
  const entries = Object.entries(files).map(([key, content]) => ({
    path: key.replace(/^!/, ''),
    ignored: key.startsWith('!'),
    content,
  }));
  const report = detectProjectReadiness(
    entries.map(({ path, ignored }) => ({ path, ignored })),
    entries.filter((f) => !f.ignored && needsReadinessContent(f.path)),
  );
  const get = (id: ReadinessRuleId) => report.checks.find((c) => c.id === id)!;
  return { report, get };
}

const PKG = JSON.stringify({ name: 'a', dependencies: { lodash: '4.17.4' } });
const WORKSPACES = JSON.stringify({ name: 'root', workspaces: ['packages/*'] });

describe('node-lockfile', () => {
  it('fails when dependencies have no lockfile', () => {
    const { get, report } = check({ 'package.json': PKG });
    expect(get('node-lockfile')).toMatchObject({ status: 'fail', severity: 'important', paths: ['package.json'] });
    expect(report.stacks).toEqual(['nodejs']);
  });

  it.each(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'npm-shrinkwrap.json', 'bun.lock', 'bun.lockb'])(
    'passes with %s',
    (lock) => {
      expect(check({ 'package.json': PKG, [lock]: '' }).get('node-lockfile').status).toBe('pass');
    },
  );

  it('accepts the root lockfile of a workspace, but not of an unrelated parent package', () => {
    expect(
      check({ 'package.json': WORKSPACES, 'yarn.lock': '', 'packages/a/package.json': PKG }).get('node-lockfile').status,
    ).toBe('pass');
    expect(
      check({ 'package.json': PKG, 'pnpm-lock.yaml': '', 'pnpm-workspace.yaml': '', 'packages/a/package.json': PKG }).get(
        'node-lockfile',
      ).status,
    ).toBe('pass');
    expect(
      check({ 'package.json': PKG, 'package-lock.json': '', 'frontend/package.json': PKG }).get('node-lockfile').paths,
    ).toEqual(['frontend/package.json']);
  });

  it('skips packages without dependencies, broken JSON, vendored code and fixtures', () => {
    const { get } = check({
      'package.json': '{"name":"a"}',
      'b/package.json': '{broken',
      'c/package.json': 'null',
      'node_modules/x/package.json': PKG,
      'test/fixtures/x/package.json': PKG,
    });
    expect(get('node-lockfile').status).toBe('na');
  });

  it('still sees a lockfile that the scan ignores', () => {
    expect(check({ 'package.json': PKG, '!package-lock.json': '' }).get('node-lockfile').status).toBe('pass');
    expect(check({ '!old/package.json': PKG }).get('node-lockfile').status).toBe('na');
  });
});

describe('python-pinned', () => {
  const status = (files: Record<string, string>) => check(files).get('python-pinned').status;

  it('fails for unpinned requirements', () => {
    expect(status({ 'requirements.txt': 'django\n' })).toBe('fail');
    expect(status({ 'requirements.txt': 'django==4.2.1\nrequests>=2\n' })).toBe('fail');
    expect(status({ 'requirements.txt': 'django==4.2.*\n' })).toBe('fail');
  });

  it('passes for pinned requirements with comments, options, hashes and markers', () => {
    expect(
      status({
        'requirements.txt':
          '# deps\n--index-url https://pypi.org/simple\ndjango[argon2]==4.2.1 ; python_version >= "3.8" \\\n    --hash=sha256:aa\nfoo===1.0 # why\nbar @ https://example.com/bar.whl\n-e .\n',
      }),
    ).toBe('pass');
  });

  it('follows -r includes, also circular ones', () => {
    expect(status({ 'requirements.txt': '-r requirements/base.txt\n', 'requirements/base.txt': 'django\n' })).toBe('fail');
    expect(status({ 'requirements.txt': '-r requirements.txt\ndjango==4.2.1\n' })).toBe('pass');
  });

  it('passes when a constraints file or a lockfile fixes the versions', () => {
    expect(status({ 'requirements.txt': '-c constraints.txt\ndjango\n' })).toBe('pass');
    expect(status({ 'requirements.txt': 'django\n', 'uv.lock': '' })).toBe('pass');
  });

  it('checks pyproject.toml and Pipfile', () => {
    const project = '[project]\nname = "a"\ndependencies = [\n  "django>=4",\n]\n';
    expect(status({ 'pyproject.toml': project })).toBe('fail');
    expect(status({ 'pyproject.toml': project, 'poetry.lock': '' })).toBe('pass');
    expect(status({ 'pyproject.toml': project, 'requirements.txt': 'django==4.2.1\n' })).toBe('pass');
    expect(status({ 'pyproject.toml': '[tool.poetry.dependencies]\npython = "^3.12"\ndjango = "^4"\n' })).toBe('fail');
    expect(status({ 'pyproject.toml': '[tool.ruff]\nline-length = 100\n' })).toBe('na');
    expect(status({ 'pyproject.toml': '[project]\ndependencies = []\n' })).toBe('na');
    expect(status({ Pipfile: '[packages]\ndjango = "*"\n' })).toBe('fail');
    expect(status({ Pipfile: '[packages]\ndjango = "*"\n', 'Pipfile.lock': '{}' })).toBe('pass');
  });

  it('accepts the root lockfile of a uv workspace only', () => {
    const member = '[project]\ndependencies = ["django"]\n';
    expect(
      status({ 'pyproject.toml': '[tool.uv.workspace]\nmembers = ["a"]\n', 'uv.lock': '', 'a/pyproject.toml': member }),
    ).toBe('pass');
    expect(status({ 'pyproject.toml': member, 'uv.lock': '', 'a/pyproject.toml': member })).toBe('fail');
  });
});

describe('env-file', () => {
  it('reports the path only, never a value', () => {
    const { get, report } = check({ 'backend/.env': 'DB_PASSWORD=hunter2value\n', '.env.production': 'export A="b"\n' });
    expect(get('env-file')).toMatchObject({ status: 'fail', paths: ['.env.production', 'backend/.env'] });
    expect(JSON.stringify(report)).not.toContain('hunter2value');
    expect(JSON.stringify(report)).not.toContain('DB_PASSWORD');
  });

  it('accepts examples and files without values', () => {
    expect(
      check({
        '.env.example': 'A=b',
        '.env.local.sample': 'A=b',
        '.env.vault': 'A=b',
        'a/.env': '# nothing\nA=\nB=""\n',
        'b/.environment': 'A=b',
      }).get('env-file').status,
    ).toBe('pass');
  });

  it('reports a file that could not be read', () => {
    const report = detectProjectReadiness([{ path: '.env', ignored: false }], []);
    expect(report.checks.find((c) => c.id === 'env-file')!.status).toBe('fail');
  });
});

describe('gitignore and dockerignore', () => {
  it('looks for .gitignore at the root', () => {
    expect(check({ 'a/.gitignore': '' }).get('gitignore')).toMatchObject({ status: 'fail', severity: 'recommended' });
    expect(check({ '.gitignore': '' }).get('gitignore').status).toBe('pass');
  });

  it('needs .dockerignore only when files are copied from the build context', () => {
    const status = (files: Record<string, string>) => check(files).get('dockerignore').status;
    const COPY = 'FROM node:22\nCOPY . .\n';
    expect(status({ Dockerfile: COPY })).toBe('fail');
    expect(status({ 'infra/api.Dockerfile': COPY, '.dockerignore': '' })).toBe('pass');
    expect(status({ Dockerfile: COPY, 'Dockerfile.dockerignore': '' })).toBe('pass');
    expect(status({ Dockerfile: 'FROM a\nCOPY --from=b /x /y\nADD https://example.com/a /a\n' })).toBe('na');
    expect(status({ 'README.md': '' })).toBe('na');
  });
});

describe('report', () => {
  it('counts results, and caps the stored paths', () => {
    const files = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`p${i}/package.json`, PKG]));
    const { report, get } = check(files);
    expect(get('node-lockfile').paths).toHaveLength(20);
    expect(get('node-lockfile').pathCount).toBe(30);
    expect(report.counts).toEqual({ important: 1, recommended: 1, pass: 1, na: 2 });
  });

  it('stays fast on hostile input', () => {
    const start = Date.now();
    const pad = ' '.repeat(200_000);
    check({ 'requirements.txt': `a${pad}b=${pad}`, 'pyproject.toml': `[project]\ndependencies${pad}[`, Dockerfile: `COPY${pad}`, '.env': `A${pad}=${pad}` });
    expect(Date.now() - start).toBeLessThan(1000);
  });
});
