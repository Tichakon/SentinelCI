import { describe, expect, it, vi } from 'vitest';
import {
  assertNoRedirectResponse,
  assertSafeDnsResolution,
  isBlockedHostname,
  isBlockedIpAddress,
  validateSafeHttpUrl,
} from './url-safety.js';

describe('url-safety SSRF helpers', () => {
  it.each([
    '0.0.0.0',
    '0.1.2.3',
    '127.0.0.1',
    '127.255.255.254',
    '169.254.169.254',
    '169.254.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '0:0:0:0:0:0:0:1',
    'fe80::1',
    'fe80::1%eth0',
    'febf::1234',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:169.254.169.254',
    '::ffff:a9fe:a9fe',
    '::127.0.0.1',
    '64:ff9b::127.0.0.1',
    '64:ff9b::169.254.169.254',
  ])('blocks unsafe IP address: %s', (ip) => {
    expect(isBlockedIpAddress(ip)).toBe(true);
  });

  it.each([
    '8.8.8.8',
    '1.1.1.1',
    '10.10.1.5',
    '172.16.0.10',
    '192.168.1.20',
    '2001:4860:4860::8888',
  ])('allows public and self-hosted RFC1918 IP: %s', (ip) => {
    expect(isBlockedIpAddress(ip)).toBe(false);
  });

  it('blocks localhost with trailing dot and internal infra services, while allowing self-hosted and dev-dojo', () => {
    expect(isBlockedHostname('localhost.')).toBe(true);
    expect(isBlockedHostname('foo.localhost.')).toBe(true);
    expect(isBlockedHostname('docker-proxy')).toBe(true);
    expect(isBlockedHostname('postgres')).toBe(true);
    expect(isBlockedHostname('redis')).toBe(true);

    expect(isBlockedHostname('github.com')).toBe(false);
    expect(isBlockedHostname('git.company.internal')).toBe(false);
    expect(isBlockedHostname('defectdojo-nginx')).toBe(false);
    expect(isBlockedHostname('sonarqube')).toBe(false);
  });

  it('normalizes decimal/hex/octal loopback tricks via URL parser and rejects them', () => {
    expect(() => validateSafeHttpUrl('http://2130706433/')).toThrow();
    expect(() => validateSafeHttpUrl('http://0x7f000001/')).toThrow();
    expect(() => validateSafeHttpUrl('http://0177.0.0.1/')).toThrow();
  });

  it('blocks hostnames whose DNS lookup resolves to a blocked IP', async () => {
    const mockLookup = vi.fn().mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '::ffff:169.254.169.254', family: 6 },
    ]);
    await expect(
      assertSafeDnsResolution('dual-stack.example.com', mockLookup),
    ).rejects.toThrow();
  });

  it('rejects 3xx redirect responses and allows 2xx/4xx', () => {
    expect(() => assertNoRedirectResponse({ status: 301 })).toThrow(/redirect/i);
    expect(() => assertNoRedirectResponse({ status: 302 })).toThrow(/redirect/i);
    expect(() => assertNoRedirectResponse({ status: 307 })).toThrow(/redirect/i);
    expect(() => assertNoRedirectResponse({ status: 308 })).toThrow(/redirect/i);
    expect(() => assertNoRedirectResponse({ status: 200 })).not.toThrow();
    expect(() => assertNoRedirectResponse({ status: 401 })).not.toThrow();
  });
});
