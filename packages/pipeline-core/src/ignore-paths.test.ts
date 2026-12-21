import { describe, expect, it } from 'vitest';
import {
  MAX_IGNORE_PATHS,
  buildSparseCheckoutContent,
  normalizeIgnorePaths,
} from './ignore-paths.js';

describe('normalizeIgnorePaths', () => {
  it('returns an empty list for empty / blank input', () => {
    expect(normalizeIgnorePaths([])).toEqual([]);
    expect(normalizeIgnorePaths(['', '   ', '\t'])).toEqual([]);
  });

  it('trims, drops leading ./ and /, and de-duplicates', () => {
    expect(
      normalizeIgnorePaths([
        '  IPS/Layouts/UserManual/ ',
        './IPS/Layouts/UserManual/',
        '/IPS/Layouts/UserManual/',
        'docs/legacy',
      ]),
    ).toEqual(['IPS/Layouts/UserManual/', 'docs/legacy']);
  });

  it('keeps Thai characters unchanged', () => {
    expect(normalizeIgnorePaths(['IPS/คู่มือ/'])).toEqual(['IPS/คู่มือ/']);
  });

  it('rejects path traversal segments', () => {
    expect(() => normalizeIgnorePaths(['../etc'])).toThrow(/\.\./);
    expect(() => normalizeIgnorePaths(['a/../b'])).toThrow(/\.\./);
    expect(() => normalizeIgnorePaths(['a/..'])).toThrow(/\.\./);
  });

  it('allows names that merely contain two dots', () => {
    expect(normalizeIgnorePaths(['a..b/c'])).toEqual(['a..b/c']);
  });

  it('rejects backslashes, control characters and NUL', () => {
    expect(() => normalizeIgnorePaths(['a\\b'])).toThrow();
    expect(() => normalizeIgnorePaths(['a\u0000b'])).toThrow();
    expect(() => normalizeIgnorePaths(['a\nb'])).toThrow();
    expect(() => normalizeIgnorePaths(['a\u007fb'])).toThrow();
  });

  it('rejects entries starting with # or ! (sparse-checkout syntax)', () => {
    expect(() => normalizeIgnorePaths(['#comment'])).toThrow();
    expect(() => normalizeIgnorePaths(['!keep/this'])).toThrow();
    expect(() => normalizeIgnorePaths(['./!secret'])).toThrow();
    expect(() => normalizeIgnorePaths(['/!secret'])).toThrow();
    expect(() => normalizeIgnorePaths(['./#comment'])).toThrow();
    expect(() => normalizeIgnorePaths(['/#comment'])).toThrow();
  });

  it('rejects entries that would exclude the whole repository', () => {
    expect(() => normalizeIgnorePaths(['/'])).toThrow();
    expect(() => normalizeIgnorePaths(['.'])).toThrow();
    expect(() => normalizeIgnorePaths(['./'])).toThrow();
    expect(() => normalizeIgnorePaths(['*'])).toThrow();
    expect(() => normalizeIgnorePaths(['**'])).toThrow();
    expect(() => normalizeIgnorePaths(['**/*'])).toThrow();
    expect(() => normalizeIgnorePaths(['**/**'])).toThrow();
    expect(() => normalizeIgnorePaths(['*/**'])).toThrow();
    expect(() => normalizeIgnorePaths(['./**/*'])).toThrow();
    expect(() => normalizeIgnorePaths(['/**'])).toThrow();
    expect(() => normalizeIgnorePaths(['?*'])).toThrow();
    expect(() => normalizeIgnorePaths(['*?'])).toThrow();
    expect(() => normalizeIgnorePaths(['?'])).toThrow();
    expect(() => normalizeIgnorePaths(['[*]'])).toThrow();
    expect(() => normalizeIgnorePaths(['[!z]*'])).toThrow();
    expect(() => normalizeIgnorePaths(['[a-z]*'])).toThrow();
  });

  it('allows legitimate targeted wildcard patterns', () => {
    expect(normalizeIgnorePaths(['*.pdf', '**/*.min.js', 'docs/*.tmp'])).toEqual([
      '*.pdf',
      '**/*.min.js',
      'docs/*.tmp',
    ]);
  });

  it('rejects .git paths including leading /./ tricks and nested .git segments', () => {
    expect(() => normalizeIgnorePaths(['.git'])).toThrow();
    expect(() => normalizeIgnorePaths(['.git/hooks'])).toThrow();
    expect(() => normalizeIgnorePaths(['/./.git'])).toThrow();
    expect(() => normalizeIgnorePaths(['/./.git/config'])).toThrow();
    expect(() => normalizeIgnorePaths(['.//.git'])).toThrow();
    expect(() => normalizeIgnorePaths(['sub/.git/hooks'])).toThrow();
  });

  it('rejects dot segments and empty path segments', () => {
    expect(() => normalizeIgnorePaths(['a/./b'])).toThrow();
    expect(() => normalizeIgnorePaths(['a//b'])).toThrow();
  });

  it('enforces the entry count and length limits', () => {
    const tooMany = Array.from({ length: MAX_IGNORE_PATHS + 1 }, (_, i) => `dir${i}/`);
    expect(() => normalizeIgnorePaths(tooMany)).toThrow(/at most/i);
    expect(() => normalizeIgnorePaths(['a'.repeat(301)])).toThrow(/300/);
    expect(normalizeIgnorePaths(['a'.repeat(300)])).toHaveLength(1);
  });
});

describe('buildSparseCheckoutContent', () => {
  it('includes everything and excludes each path anchored at the repo root', () => {
    expect(buildSparseCheckoutContent(['IPS/Layouts/UserManual/', 'docs/legacy'])).toBe(
      '/*\n!/IPS/Layouts/UserManual/\n!/docs/legacy\n',
    );
  });

  it('leaves slash-free patterns unanchored so they match at any depth', () => {
    expect(buildSparseCheckoutContent(['*.pdf', 'node_modules'])).toBe(
      '/*\n!*.pdf\n!node_modules\n',
    );
  });

  it('does not anchor a bare directory name with only a trailing slash', () => {
    expect(buildSparseCheckoutContent(['vendor/'])).toBe('/*\n!vendor/\n');
  });
});
