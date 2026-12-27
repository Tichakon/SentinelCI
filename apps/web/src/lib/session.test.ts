import { describe, expect, it } from 'vitest';
import { expiredSessionUrl, safeNextPath } from './session';

describe('safeNextPath', () => {
  it('keeps paths inside the app', () => {
    expect(safeNextPath('/scans/new?projectId=1#x')).toBe('/scans/new?projectId=1#x');
  });

  it.each([
    null,
    '',
    'scans',
    '//evil.example',
    '/\\evil.example',
    '/\t/evil.example',
    'https://evil.example/a',
    'javascript:alert(1)',
    '/settings',
    '/settings?session=expired',
  ])('ignores %j', (value) => {
    expect(safeNextPath(value)).toBeNull();
  });
});

describe('expiredSessionUrl', () => {
  it('remembers the page the user was on', () => {
    const url = new URL(expiredSessionUrl('/scans/new', '?projectId=1'), 'http://x');
    expect(url.pathname).toBe('/settings');
    expect(url.searchParams.get('session')).toBe('expired');
    expect(url.searchParams.get('next')).toBe('/scans/new?projectId=1');
  });

  it('adds no return page when already on settings', () => {
    expect(expiredSessionUrl('/settings', '')).toBe('/settings?session=expired');
  });
});
