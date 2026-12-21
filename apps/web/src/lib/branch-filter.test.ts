import { describe, expect, it } from 'vitest';
import { buildBranchOptions, filterBranches, pickPreferredBranch } from './branch-filter';

describe('buildBranchOptions', () => {
  it('returns branches as-is when currentValue is empty or already present', () => {
    expect(buildBranchOptions(['main', 'develop'], '')).toEqual(['main', 'develop']);
    expect(buildBranchOptions(['main', 'develop'], 'develop')).toEqual(['main', 'develop']);
  });

  it('prepends currentValue when it is not in remote branches', () => {
    expect(buildBranchOptions(['main', 'develop'], 'feature/custom')).toEqual([
      'feature/custom',
      'main',
      'develop',
    ]);
  });
});

describe('filterBranches', () => {
  const branches = ['main', 'develop', 'feature/auth-oauth', 'release/v1.2.0', 'HOTFIX/login'];

  it('returns all branches when query is empty or whitespace', () => {
    expect(filterBranches(branches, '')).toEqual(branches);
    expect(filterBranches(branches, '   ')).toEqual(branches);
  });

  it('matches case-insensitively by substring', () => {
    expect(filterBranches(branches, 'oauth')).toEqual(['feature/auth-oauth']);
    expect(filterBranches(branches, 'hotfix')).toEqual(['HOTFIX/login']);
    expect(filterBranches(branches, 'v1.2')).toEqual(['release/v1.2.0']);
  });

  it('trims query whitespace and returns empty array when nothing matches', () => {
    expect(filterBranches(branches, '  dev  ')).toEqual(['develop']);
    expect(filterBranches(branches, 'nonexistent')).toEqual([]);
  });
});

describe('pickPreferredBranch', () => {
  it('auto-selects master when currentValue is default main and repo uses master', () => {
    expect(pickPreferredBranch(['develop', 'master'], 'main')).toBe('master');
    expect(pickPreferredBranch(['develop', 'master'], '')).toBe('master');
  });

  it('falls back to first branch when neither main nor master exists', () => {
    expect(pickPreferredBranch(['trunk', 'dev'], 'main')).toBe('trunk');
  });

  it('returns null when currentValue already exists or is a custom branch', () => {
    expect(pickPreferredBranch(['main', 'develop'], 'main')).toBeNull();
    expect(pickPreferredBranch(['master', 'develop'], 'feature/x')).toBeNull();
    expect(pickPreferredBranch([], 'main')).toBeNull();
  });
});
