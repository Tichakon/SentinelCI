import { lookup as dnsLookup } from 'node:dns/promises';

export type DnsLookupImpl = (
  hostname: string,
  options: { all: true },
) => Promise<Array<{ address: string; family: number }>>;

const BLOCKED_EXACT_HOSTS = new Set([
  'localhost',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.com',
  'instance-data',
  // SentinelCI internal infrastructure services on scanner_internal network
  'docker-proxy',
  'postgres',
  'redis',
  'egress-proxy',
  'defectdojo-postgres',
  'defectdojo-initializer',
  'api',
  'worker',
  'web',
]);

function parseIpv4(raw: string): [number, number, number, number] | null {
  const parts = raw.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const n = Number(part);
    if (n < 0 || n > 255) {
      return null;
    }
    octets.push(n);
  }
  return [octets[0]!, octets[1]!, octets[2]!, octets[3]!];
}

function isBlockedIpv4Octets(octets: [number, number, number, number]): boolean {
  const [a, b] = octets;
  // 0.0.0.0/8 (unspecified / current network)
  if (a === 0) return true;
  // 127.0.0.0/8 (loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (link-local & cloud IMDS 169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 224.0.0.0/4 (multicast) & 240.0.0.0/4 (reserved / broadcast)
  if (a >= 224) return true;
  return false;
}

function parseIpv6(raw: string): number[] | null {
  const clean = raw.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0] ?? '';
  if (!clean.includes(':')) {
    return null;
  }

  let normalized = clean;
  // Handle embedded dotted-quad IPv4 suffix, e.g. ::ffff:127.0.0.1
  const lastColon = normalized.lastIndexOf(':');
  const tail = normalized.slice(lastColon + 1);
  if (tail.includes('.')) {
    const ipv4 = parseIpv4(tail);
    if (!ipv4) return null;
    const hi = ((ipv4[0] << 8) | ipv4[1]).toString(16);
    const lo = ((ipv4[2] << 8) | ipv4[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const doubleColonParts = normalized.split('::');
  if (doubleColonParts.length > 2) {
    return null;
  }

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const groups = side.split(':');
    const out: number[] = [];
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) {
        return null;
      }
      out.push(parseInt(g, 16));
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSide(doubleColonParts[0]!);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSide(doubleColonParts[0]!);
  const right = parseSide(doubleColonParts[1]!);
  if (!left || !right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;

  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function hextetsToIpv4(h6: number, h7: number): [number, number, number, number] {
  return [(h6 >> 8) & 0xff, h6 & 0xff, (h7 >> 8) & 0xff, h7 & 0xff];
}

export function isBlockedIpAddress(rawIp: string): boolean {
  const clean = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0] ?? '';
  if (!clean) return true;

  const ipv4 = parseIpv4(clean);
  if (ipv4) {
    return isBlockedIpv4Octets(ipv4);
  }

  const ipv6 = parseIpv6(clean);
  if (!ipv6) {
    return false;
  }

  const [h0, h1, h2, h3, h4, h5, h6, h7] = ipv6 as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];

  const allZeroPrefix = h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0;
  // ::/128 (unspecified) and ::1/128 (loopback)
  if (allZeroPrefix && h5 === 0 && h6 === 0 && (h7 === 0 || h7 === 1)) {
    return true;
  }
  // fe80::/10 (link-local)
  if ((h0 & 0xffc0) === 0xfe80) {
    return true;
  }
  // ff00::/8 (multicast)
  if ((h0 & 0xff00) === 0xff00) {
    return true;
  }
  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  if (allZeroPrefix && h5 === 0xffff) {
    return isBlockedIpv4Octets(hextetsToIpv4(h6, h7));
  }
  // ::/96 (IPv4-compatible IPv6)
  if (allZeroPrefix && h5 === 0) {
    return isBlockedIpv4Octets(hextetsToIpv4(h6, h7));
  }
  // 64:ff9b::/96 (NAT64 well-known prefix)
  if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    return isBlockedIpv4Octets(hextetsToIpv4(h6, h7));
  }

  return false;
}

export function isBlockedHostname(hostname: string): boolean {
  const normalized = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');

  if (!normalized) {
    return true;
  }

  if (BLOCKED_EXACT_HOSTS.has(normalized) || normalized.endsWith('.localhost')) {
    return true;
  }

  if (isBlockedIpAddress(normalized)) {
    return true;
  }

  return false;
}

export function validateSafeHttpUrl(rawUrl: string, label = 'URL'): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${label} ไม่ถูกต้อง กรุณาระบุ URL ที่ขึ้นต้นด้วย https:// หรือ http://`);
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`${label} ต้องใช้โปรโตคอล http:// หรือ https:// เท่านั้น`);
  }

  if (parsed.username || parsed.password) {
    throw new Error(`ห้ามใส่ username หรือ password ใน ${label}`);
  }

  if (isBlockedHostname(parsed.hostname)) {
    throw new Error('ไม่อนุญาตให้เชื่อมต่อกับ host ดังกล่าวด้วยเหตุผลด้านความปลอดภัย');
  }

  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
}

export async function assertSafeDnsResolution(
  hostname: string,
  lookupImpl: DnsLookupImpl = dnsLookup as unknown as DnsLookupImpl,
): Promise<void> {
  if (isBlockedHostname(hostname)) {
    throw new Error('ไม่อนุญาตให้เชื่อมต่อกับ host ดังกล่าวด้วยเหตุผลด้านความปลอดภัย');
  }

  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  // Skip DNS lookup for literal IPs (already checked above)
  if (parseIpv4(clean) || parseIpv6(clean)) {
    return;
  }

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await lookupImpl(clean, { all: true });
  } catch {
    // Let fetch report DNS resolution failures normally
    return;
  }

  for (const entry of addresses) {
    if (isBlockedIpAddress(entry.address)) {
      throw new Error('ไม่อนุญาตให้เชื่อมต่อกับ host ที่ชี้ไปยัง IP ภายในที่ถูกจำกัดด้วยเหตุผลด้านความปลอดภัย');
    }
  }
}

export function assertNoRedirectResponse(res: Pick<Response, 'status'>): void {
  if (res.status >= 300 && res.status < 400) {
    throw new Error(
      `ไม่อนุญาตให้ปลายทางทำ HTTP redirect (HTTP ${res.status}) ด้วยเหตุผลด้านความปลอดภัย`,
    );
  }
}
