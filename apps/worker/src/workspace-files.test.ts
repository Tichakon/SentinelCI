import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createSafeLocalFileResolver,
  resolveSafeWorkspaceFile,
} from './workspace-files.js';

function probeFileSymlinksSupported(): boolean {
  const dir = mkdtempSync(join(tmpdir(), 'sentinelci-symlink-probe-'));
  try {
    const target = join(dir, 'target.txt');
    const link = join(dir, 'link.txt');
    writeFileSync(target, 'ok', 'utf8');
    symlinkSync(target, link, 'file');
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const fileSymlinksSupported = probeFileSymlinksSupported();

describe('workspace-files symlink traversal protection', () => {
  let sandboxRoot: string;
  let workspaceDir: string;
  let outsideDir: string;
  let outsideSecretPath: string;

  beforeEach(async () => {
    sandboxRoot = await mkdtemp(join(tmpdir(), 'sentinelci-ws-files-'));
    workspaceDir = join(sandboxRoot, 'workspace');
    outsideDir = join(sandboxRoot, 'outside');
    await mkdir(join(workspaceDir, 'ci'), { recursive: true });
    await mkdir(outsideDir, { recursive: true });

    outsideSecretPath = join(outsideDir, 'secret.txt');
    await writeFile(outsideSecretPath, 'SUPER_SECRET=1\n', 'utf8');
    await writeFile(join(workspaceDir, '.gitlab-ci.yml'), 'stages: [test]\n', 'utf8');
    await writeFile(join(workspaceDir, 'ci', 'base.yml'), '.base:\n  stage: test\n', 'utf8');
  });

  afterEach(async () => {
    await rm(sandboxRoot, { recursive: true, force: true });
  });

  it('reads regular files inside the workspace', () => {
    const resolveLocal = createSafeLocalFileResolver(workspaceDir);
    expect(resolveLocal('.gitlab-ci.yml')).toBe('stages: [test]\n');
    expect(resolveLocal('ci/base.yml')).toBe('.base:\n  stage: test\n');
    expect(resolveLocal('/ci/base.yml')).toBe('.base:\n  stage: test\n');
  });

  it.skipIf(!fileSymlinksSupported)(
    'blocks direct file symlinks pointing outside the workspace (e.g. .gitlab-ci.yml -> /outside/secret.txt)',
    async () => {
      const evilCiPath = join(workspaceDir, 'evil-ci.yml');
      await symlink(outsideSecretPath, evilCiPath, 'file');

      expect(resolveSafeWorkspaceFile(workspaceDir, 'evil-ci.yml')).toBeNull();
      const resolveLocal = createSafeLocalFileResolver(workspaceDir);
      expect(resolveLocal('evil-ci.yml')).toBeNull();
    },
  );

  it('blocks symlinks through a symlinked directory pointing outside the workspace', async () => {
    const evilDirLink = join(workspaceDir, 'linked-outside');
    await symlink(outsideDir, evilDirLink, process.platform === 'win32' ? 'junction' : 'dir');

    expect(resolveSafeWorkspaceFile(workspaceDir, 'linked-outside/secret.txt')).toBeNull();
    const resolveLocal = createSafeLocalFileResolver(workspaceDir);
    expect(resolveLocal('linked-outside/secret.txt')).toBeNull();
  });

  it('allows directory symlinks whose real target stays inside the workspace', async () => {
    const internalDirLink = join(workspaceDir, 'ci-alias');
    await symlink(
      join(workspaceDir, 'ci'),
      internalDirLink,
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    const resolveLocal = createSafeLocalFileResolver(workspaceDir);
    expect(resolveLocal('ci-alias/base.yml')).toBe('.base:\n  stage: test\n');
  });

  it.skipIf(!fileSymlinksSupported)(
    'allows file symlinks whose real target stays inside the workspace',
    async () => {
      const internalLink = join(workspaceDir, 'ci', 'alias.yml');
      await symlink(join(workspaceDir, 'ci', 'base.yml'), internalLink, 'file');

      const resolveLocal = createSafeLocalFileResolver(workspaceDir);
      expect(resolveLocal('ci/alias.yml')).toBe('.base:\n  stage: test\n');
    },
  );

  it('blocks path traversal, NUL bytes, missing files, and directories', () => {
    expect(resolveSafeWorkspaceFile(workspaceDir, '../outside/secret.txt')).toBeNull();
    expect(resolveSafeWorkspaceFile(workspaceDir, 'ci\0.yml')).toBeNull();
    expect(resolveSafeWorkspaceFile(workspaceDir, 'does-not-exist.yml')).toBeNull();
    expect(resolveSafeWorkspaceFile(workspaceDir, 'ci')).toBeNull();
    expect(resolveSafeWorkspaceFile(workspaceDir, '.')).toBeNull();
  });
});
