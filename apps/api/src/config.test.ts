import { describe, expect, it } from 'vitest';
import { parseTrustProxy, resolveJwtSecret } from './config.js';

describe('resolveJwtSecret', () => {
  it('accepts a long private value', () => {
    expect(resolveJwtSecret({ JWT_SECRET: 'x'.repeat(32) })).toBe('x'.repeat(32));
  });

  it.each([
    undefined,
    '',
    '   ',
    'too-short-secret',
    'change-me-in-production-jwt-secret',
    'change-me-jwt-signing-secret',
    'dev-jwt-secret-change-in-production',
  ])('refuses %j and never prints it', (value) => {
    let message = '';
    try {
      resolveJwtSecret({ JWT_SECRET: value });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/JWT_SECRET/);
    if (value?.trim()) expect(message).not.toContain(value);
  });

  it('allows a default only with ALLOW_INSECURE_DEFAULTS=true, but never an empty key', () => {
    const env = { ALLOW_INSECURE_DEFAULTS: 'true' };
    expect(resolveJwtSecret({ ...env, JWT_SECRET: 'change-me-jwt-signing-secret' })).toBe(
      'change-me-jwt-signing-secret',
    );
    expect(resolveJwtSecret({ ...env, JWT_SECRET: '' }).length).toBeGreaterThan(0);
  });
});

describe('parseTrustProxy', () => {
  it('trusts nobody by default', () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy(' ')).toBe(false);
  });

  it('accepts addresses and ranges', () => {
    expect(parseTrustProxy('127.0.0.1, 172.18.0.0/16,fd00::/8')).toEqual([
      '127.0.0.1',
      '172.18.0.0/16',
      'fd00::/8',
    ]);
  });

  it.each(['true', '*', '1', '0.0.0.0/0', '::/0', '10.0.0.0/33', 'proxy.local', '10.0.0.1/8/8'])(
    'refuses %s',
    (value) => {
      expect(() => parseTrustProxy(value)).toThrow(/TRUST_PROXY/);
    },
  );
});
