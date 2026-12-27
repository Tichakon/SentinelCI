import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkoutWithIgnorePaths } from './clone.js';
import { analyzeWorkspaceReadiness } from './readiness-scan.js';

const PKG = '{"dependencies":{"lodash":"4.17.4"}}';

describe('analyzeWorkspaceReadiness', () => {
  let dir: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  };
  const commit = () => {
    git('add', '-A', '-f');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'x');
  };
  const failed = async () =>
    (await analyzeWorkspaceReadiness(dir)).checks.filter((c) => c.status === 'fail').map((c) => [c.id, c.paths]);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'readiness-'));
    git('init', '-q');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('checks committed files, including non-ASCII paths', async () => {
    write('โปรเจกต์/package.json', PKG);
    write('.env', 'A=secret-value\n');
    commit();
    write('.gitignore', 'untracked');
    expect(await failed()).toEqual([
      ['node-lockfile', ['โปรเจกต์/package.json']],
      ['env-file', ['.env']],
      ['gitignore', ['.gitignore']],
    ]);
  });

  it('does not report ignored paths, but knows an ignored lockfile exists', async () => {
    write('.gitignore', '');
    write('package.json', PKG);
    write('package-lock.json', '{}');
    write('old/.env', 'A=b\n');
    commit();
    await checkoutWithIgnorePaths(dir, ['old', 'package-lock.json'], process.env);
    expect(await failed()).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('does not follow symlinks out of the workspace', async () => {
    write('.gitignore', '');
    symlinkSync('/etc/passwd', join(dir, 'package.json'));
    commit();
    expect((await analyzeWorkspaceReadiness(dir)).stacks).toEqual([]);
  });
});
