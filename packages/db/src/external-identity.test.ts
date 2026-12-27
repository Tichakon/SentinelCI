import { describe, expect, it } from 'vitest';
import {
  buildDefectDojoProjectLabel,
  createExternalIdentity,
  isSameRepository,
  toProjectSlug,
} from './external-identity.js';

const REPO = 'https://github.com/org/app';
const slug = (name: string, repo = REPO) => createExternalIdentity(name, repo).sonarProjectSlug;

describe('createExternalIdentity', () => {
  it.each([
    ['ระบบจ่ายเงิน', 'ระบบคลังสินค้า'],
    ['ระบบ API', 'บริการ API'],
    ['Pay Service', 'pay-service'],
    ['🚀', '🔥'],
    ['mimi', 'mimi'],
  ])('gives %s and %s different values that SonarQube accepts', (a, b) => {
    const [x, y] = [createExternalIdentity(a, REPO), createExternalIdentity(b, REPO)];
    expect(x.sonarProjectSlug).not.toBe(y.sonarProjectSlug);
    expect(x.defectdojoProductName).not.toBe(y.defectdojoProductName);
    for (const value of [x.sonarProjectSlug, y.sonarProjectSlug]) {
      expect(value).toMatch(/^[a-z0-9._-]*[a-z._-][a-z0-9._-]*$/);
    }
  });

  it('keeps the name and the repository, including its port, readable', () => {
    expect(createExternalIdentity('mimi', 'https://git.example.com:8443/team/mimi')).toEqual({
      defectdojoProductName: expect.stringMatching(/^mimi \(git\.example\.com:8443\/team\/mimi\) #[0-9a-f]{8}$/),
      sonarProjectSlug: expect.stringMatching(/^mimi-[0-9a-f]{8}$/),
    });
  });

  it('separates slug + branch pairs that used to join into one key', () => {
    expect(`${slug('app')}-feature-x`).not.toBe(`${slug('app-feature')}-x`);
  });

  it('stays within the target limits without cutting the unique part', () => {
    const id = createExternalIdentity('n'.repeat(120), `https://example.com/${'p'.repeat(500)}`);
    expect(id.defectdojoProductName.length).toBeLessThanOrEqual(255);
    expect(id.defectdojoProductName).toMatch(/ #[0-9a-f]{8}$/);
    expect(id.sonarProjectSlug.length).toBeLessThanOrEqual(200);
    expect(id.sonarProjectSlug).toMatch(/-[0-9a-f]{8}$/);
  });
});

describe('isSameRepository', () => {
  it.each([
    ['https://github.com/Org/App.git', 'ssh://git@github.com/org/app', true],
    ['https://git.example.com/o/r', 'ssh://git@git.example.com:2222/o/r', true],
    ['https://git.example.com:8443/o/r', 'https://git.example.com:9443/o/r', false],
    ['https://github.com/org/app', 'https://github.com/org/other', false],
    ['https://github.com/org/app', 'https://gitlab.com/org/app', false],
    ['not a url', 'https://gitlab.com/org/app', false],
  ])('%s and %s: %s', (a, b, same) => {
    expect(isSameRepository(a, b)).toBe(same);
  });
});

describe('names used before identities were stored', () => {
  it('uses the plain project name when no other project shares it', () => {
    expect(buildDefectDojoProjectLabel('mimi', 'https://github.com/tichakon/mimi.git', false)).toBe('mimi');
  });

  it('appends the repo path only when the project name collides with another repo', () => {
    expect(buildDefectDojoProjectLabel('api', 'https://gitlab.company.com/team/api.git', true)).toBe(
      'api (gitlab.company.com/team/api)',
    );
  });

  it('converts project names into SonarQube-safe slugs', () => {
    expect(toProjectSlug('mimi')).toBe('mimi');
    expect(toProjectSlug('Payment Service (github.com/org/pay)')).toBe('payment-service-github.com-org-pay');
    expect(toProjectSlug('   ')).toBe('project');
  });
});
