import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildCloneArgs, checkoutWithIgnorePaths, withCloneHint } from './clone.js';

function hasGit(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe('buildCloneArgs', () => {
  it('keeps the existing clone flags and adds --no-checkout only when asked', () => {
    const plain = buildCloneArgs('main', 'https://example.com/a.git', '/ws', false);
    expect(plain).toEqual([
      'clone',
      '--depth',
      '1',
      '--no-recurse-submodules',
      '--branch',
      'main',
      '--',
      'https://example.com/a.git',
      '/ws',
    ]);

    const sparse = buildCloneArgs('main', 'https://example.com/a.git', '/ws', true);
    expect(sparse).toContain('--no-checkout');
    expect(sparse.indexOf('--no-checkout')).toBeLessThan(sparse.indexOf('--'));
    expect(sparse.slice(-3)).toEqual(['--', 'https://example.com/a.git', '/ws']);
  });
});

describe('withCloneHint', () => {
  it('explains "Filename too long" and points to Ignore paths', () => {
    const msg = withCloneHint('error: unable to create file x: Filename too long');
    expect(msg).toContain('Filename too long');
    expect(msg).toMatch(/Ignore paths/);
    expect(msg).toMatch(/255/);
  });

  it('leaves unrelated errors untouched', () => {
    expect(withCloneHint('fatal: repository not found')).toBe('fatal: repository not found');
  });
});

describe.skipIf(!hasGit())('checkoutWithIgnorePaths', () => {
  let root: string;
  let origin: string;
  let target: string;

  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@example.com',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@example.com',
      },
    });

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'clone-test-'));
    origin = join(root, 'origin');
    target = join(root, 'target');
    await mkdir(origin);
    git(origin, 'init', '-q', '-b', 'main');
    await mkdir(join(origin, 'IPS', 'Layouts', 'UserManual'), { recursive: true });
    await mkdir(join(origin, 'src'), { recursive: true });
    await mkdir(join(origin, 'src', 'vendor'), { recursive: true });
    await writeFile(join(origin, 'IPS', 'Layouts', 'UserManual', 'manual.pdf'), 'pdf');
    await writeFile(join(origin, 'IPS', 'keep.txt'), 'keep');
    await writeFile(join(origin, 'src', 'app.cs'), 'class A {}');
    await writeFile(join(origin, 'src', 'vendor', 'lib.js'), 'x');
    await writeFile(join(origin, 'top.min.js'), 'x');
    await writeFile(join(origin, 'src', 'deep.min.js'), 'x');
    git(origin, 'add', '-A');
    git(origin, 'commit', '-q', '-m', 'init');
    git(
      root,
      'clone',
      '-q',
      '--depth',
      '1',
      '--no-checkout',
      '--branch',
      'main',
      `file://${origin.replace(/\\/g, '/')}`,
      target,
    );
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('does not write ignored paths into the working tree but keeps everything else', async () => {
    await checkoutWithIgnorePaths(target, ['IPS/Layouts/UserManual/', 'vendor/', '*.min.js'], process.env);

    expect(existsSync(join(target, 'IPS', 'Layouts', 'UserManual', 'manual.pdf'))).toBe(false);
    expect(existsSync(join(target, 'src', 'vendor', 'lib.js'))).toBe(false);
    expect(existsSync(join(target, 'top.min.js'))).toBe(false);
    expect(existsSync(join(target, 'src', 'deep.min.js'))).toBe(false);

    expect(await readFile(join(target, 'IPS', 'keep.txt'), 'utf8')).toBe('keep');
    expect(await readFile(join(target, 'src', 'app.cs'), 'utf8')).toBe('class A {}');
    expect(git(target, 'rev-parse', 'HEAD').trim()).toMatch(/^[0-9a-f]{40}$/);
  });

  it('anchors patterns that contain a slash at the repository root', async () => {
    // "Layouts/UserManual/" is not at the root, so it must NOT match IPS/Layouts/UserManual/
    await checkoutWithIgnorePaths(target, ['Layouts/UserManual/'], process.env);
    expect(existsSync(join(target, 'IPS', 'Layouts', 'UserManual', 'manual.pdf'))).toBe(true);
  });

  it('rejects unsafe entries before touching the repository', async () => {
    await expect(checkoutWithIgnorePaths(target, ['../outside'], process.env)).rejects.toThrow(/\.\./);
    expect(existsSync(join(target, '.git', 'info', 'sparse-checkout'))).toBe(false);
  });
});
