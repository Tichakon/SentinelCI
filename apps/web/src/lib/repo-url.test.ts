import { describe, expect, it } from 'vitest';
import { toBrowsableRepoUrl } from './repo-url';

describe('toBrowsableRepoUrl', () => {
  it('converts https repo URL and strips trailing .git', () => {
    expect(toBrowsableRepoUrl('https://github.com/org/sentinel.git')).toBe(
      'https://github.com/org/sentinel',
    );
    expect(toBrowsableRepoUrl('https://gitlab.example.com/group/sub/app')).toBe(
      'https://gitlab.example.com/group/sub/app',
    );
  });

  it('keeps http URL with custom port and strips embedded credentials', () => {
    expect(toBrowsableRepoUrl('http://user:pass@git.internal:8080/team/repo.git')).toBe(
      'http://git.internal:8080/team/repo',
    );
  });

  it('converts SCP-style SSH URL to https', () => {
    expect(toBrowsableRepoUrl('git@github.com:Tichakon/SentinelCI.git')).toBe(
      'https://github.com/Tichakon/SentinelCI',
    );
    expect(toBrowsableRepoUrl('git@gitlab.corp.local:sec/team/app.git')).toBe(
      'https://gitlab.corp.local/sec/team/app',
    );
  });

  it('converts ssh:// URL to https without SSH port', () => {
    expect(toBrowsableRepoUrl('ssh://git@gitlab.corp.local:2222/sec/app.git')).toBe(
      'https://gitlab.corp.local/sec/app',
    );
  });

  it('rejects unsafe schemes and invalid inputs', () => {
    expect(toBrowsableRepoUrl('javascript:alert(1)')).toBeNull();
    expect(toBrowsableRepoUrl('data:text/html,<h1>x</h1>')).toBeNull();
    expect(toBrowsableRepoUrl('file:///etc/passwd')).toBeNull();
    expect(toBrowsableRepoUrl('')).toBeNull();
    expect(toBrowsableRepoUrl('   ')).toBeNull();
    expect(toBrowsableRepoUrl(null)).toBeNull();
  });
});
