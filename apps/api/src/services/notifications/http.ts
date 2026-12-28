import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { isBlockedHostname, isBlockedIpAddress } from '../url-safety.js';

const TIMEOUT_MS = 10_000;

/** `code` is stored and shown, so it never contains the address, which may hold a token. */
export class DeliveryError extends Error {
  constructor(
    readonly code: string,
    /** Trying again cannot help. */
    readonly permanent: boolean,
  ) {
    super(code);
  }
}

const privateRanges = new BlockList();
for (const [net, prefix] of [
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['100.64.0.0', 10],
  ['198.18.0.0', 15],
] as const) {
  privateRanges.addSubnet(net, prefix, 'ipv4');
}
privateRanges.addSubnet('fc00::', 7, 'ipv6');
// NAT64 addresses reach IPv4 hosts, private ones included
privateRanges.addSubnet('64:ff9b::', 96, 'ipv6');

/** Whether a message may be sent to this IP address. */
export function checkAddress(address: string, allowPrivate: boolean): boolean {
  if (isBlockedIpAddress(address)) {
    return false;
  }
  return allowPrivate || !privateRanges.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
}

const hostOf = (url: URL) => url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');

/**
 * Any project owner can enter an address, so internal systems stay out of reach unless the server
 * admin listed the host. Throws for everything else.
 */
export function validateNotificationUrl(raw: string, internalHosts: ReadonlySet<string>): URL {
  const url = new URL(raw.trim());
  const host = hostOf(url);
  const internal = internalHosts.has(host);
  const schemeAllowed = url.protocol === 'https:' || (internal && url.protocol === 'http:');
  if (
    !schemeAllowed ||
    url.username ||
    url.password ||
    isBlockedHostname(host) ||
    (isIP(host) !== 0 && !checkAddress(host, internal))
  ) {
    throw new Error('This address is not allowed');
  }
  return url;
}

interface PostOptions {
  resolve?: (host: string) => Promise<Array<{ address: string; family: number }>>;
  isAllowed?: (address: string, allowPrivate: boolean) => boolean;
  timeoutMs?: number;
}

/** Posts JSON without following redirects. Resolves on a 2xx answer, else throws DeliveryError. */
export async function postJson(
  url: URL,
  payload: unknown,
  internalHosts: ReadonlySet<string>,
  options: PostOptions = {},
): Promise<void> {
  const resolve = options.resolve ?? ((host) => dnsLookup(host, { all: true }));
  const isAllowed = options.isAllowed ?? checkAddress;
  const allowPrivate = internalHosts.has(hostOf(url));
  // The connection uses exactly the addresses checked here, so DNS cannot answer differently later
  const lookup: LookupFunction = (host, lookupOptions, callback) => {
    resolve(host).then(
      (addresses) => {
        if (addresses.length === 0 || !addresses.every((a) => isAllowed(a.address, allowPrivate))) {
          callback(new DeliveryError('blocked_address', true), '', 0);
        } else if (lookupOptions.all) {
          callback(null, addresses);
        } else {
          callback(null, addresses[0]!.address, addresses[0]!.family);
        }
      },
      (err: Error) => callback(err, '', 0),
    );
  };
  const body = JSON.stringify(payload);
  const signal = AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS);
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;

  const status = await new Promise<number>((done, fail) => {
    const req = send(
      url,
      {
        method: 'POST',
        agent: false,
        lookup,
        signal,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(body),
          'User-Agent': 'SentinelCI',
        },
      },
      (res) => {
        // Only the status matters; the answer is neither read nor kept
        res.on('error', () => undefined);
        done(res.statusCode ?? 0);
        res.destroy();
      },
    );
    req.on('error', (err) => {
      if (err instanceof DeliveryError) fail(err);
      else fail(new DeliveryError(signal.aborted ? 'timeout' : 'connection_failed', false));
    });
    req.end(body);
  });
  if (status < 200 || status >= 300) {
    const temporary = status >= 500 || status === 408 || status === 429;
    throw new DeliveryError(`http_${status}`, !temporary);
  }
}
