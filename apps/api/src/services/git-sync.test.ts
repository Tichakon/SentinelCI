import { describe, expect, it } from 'vitest';
import { validateGitUrl } from './git-sync.js';

describe('validateGitUrl', () => {
  it('accepts clean https:// and ssh:// URLs including ssh username without password', () => {
    expect(validateGitUrl('https://github.com/acme/web-app.git')).toBe(
      'https://github.com/acme/web-app.git',
    );
    expect(validateGitUrl('ssh://git@gitlab.company.com/acme/web-app.git')).toBe(
      'ssh://git@gitlab.company.com/acme/web-app.git',
    );
  });

  it.each([
    'https://user:pass@github.com/acme/web-app.git',
    'https://ghp_secretToken123@github.com/acme/web-app.git',
    'https://oauth2:glpat_secret@gitlab.com/acme/web-app.git',
    'ssh://git:secretpass@gitlab.com/acme/web-app.git',
    'ssh://:secretpass@gitlab.com/acme/web-app.git',
  ])('rejects embedded credentials in Git URL: %s', (badUrl) => {
    expect(() => validateGitUrl(badUrl)).toThrow(/credential|password/i);
  });

  it.each([
    'file:///etc/passwd',
    'http://github.com/acme/web-app.git',
    '-u./payload',
    'https://127.0.0.1/acme/repo.git',
    'https://localhost/acme/repo.git',
    'https://[::1]/acme/repo.git',
    'https://[::ffff:127.0.0.1]/acme/repo.git',
    'https://169.254.169.254/latest/meta-data',
    'https://docker-proxy:2375/containers/json',
    'ssh://git@127.0.0.1/acme/repo.git',
  ])('rejects unsafe protocol, option injection, or blocked SSRF host: %s', (badUrl) => {
    expect(() => validateGitUrl(badUrl)).toThrow();
  });
});
