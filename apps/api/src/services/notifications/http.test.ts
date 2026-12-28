import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { checkAddress, postJson, validateNotificationUrl } from './http.js';

const NONE = new Set<string>();
const INTERNAL = new Set(['hooks.corp.example']);
let server: Server | undefined;
afterEach(() => new Promise<void>((done) => (server ? server.close(() => done()) : done())));

async function listen(handler: RequestListener): Promise<number> {
  server = createServer(handler);
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
  return (server.address() as AddressInfo).port;
}
const toLoopback = async () => [{ address: '127.0.0.1', family: 4 }];
const failure = (promise: Promise<unknown>) =>
  promise.then(() => 'sent', (err: { code?: string; permanent?: boolean }) => [err.code, err.permanent]);

describe('validateNotificationUrl', () => {
  it('keeps the query string, where many services put their token', () => {
    const url = 'https://prod-1.example.com:443/workflows/x?sig=a%2Fb&sv=1';
    expect(validateNotificationUrl(url, NONE).search).toBe('?sig=a%2Fb&sv=1');
  });

  it('rejects unsafe addresses', () => {
    for (const bad of [
      'not a url',
      'ftp://example.com/x',
      'file:///etc/passwd',
      'http://example.com/x',
      'https://user:pw@example.com/x',
      'https://localhost/x',
      'https://redis/x',
      'https://postgres./x',
      'https://127.0.0.1/x',
      'https://2130706433/x',
      'https://0x7f.1/x',
      'https://[::1]/x',
      'https://[::ffff:10.0.0.1]/x',
      'https://169.254.169.254/latest',
      'https://10.0.0.5/x',
      'https://172.16.0.1/x',
      'https://192.168.1.1/x',
      'https://100.64.0.1/x',
      'https://[fd00::1]/x',
    ]) {
      expect(() => validateNotificationUrl(bad, NONE), bad).toThrow();
    }
  });

  it('accepts plain http only for hosts the server admin listed, never for our own services', () => {
    expect(validateNotificationUrl('http://hooks.corp.example/x', INTERNAL).hostname).toBe('hooks.corp.example');
    expect(() => validateNotificationUrl('http://redis:6379/', new Set(['redis']))).toThrow();
  });
});

it('checkAddress blocks private ranges unless allowed, and loopback always', () => {
  expect(checkAddress('93.184.216.34', false)).toBe(true);
  for (const ip of ['10.1.2.3', '192.168.0.9', '::ffff:192.168.0.9', 'fd12::1', '100.100.0.1']) {
    expect(checkAddress(ip, false), ip).toBe(false);
    expect(checkAddress(ip, true), ip).toBe(true);
  }
  for (const ip of ['127.0.0.1', '169.254.169.254', '::1', 'fe80::1', '0.0.0.0']) {
    expect(checkAddress(ip, true), ip).toBe(false);
  }
});

describe('postJson', () => {
  const send = (port: number, resolve: typeof toLoopback, isAllowed = () => true) =>
    postJson(new URL(`http://hooks.corp.example:${port}/x?t=secret`), { a: 1 }, INTERNAL, { resolve, isAllowed, timeoutMs: 300 });

  it('delivers the body', async () => {
    let seen = '';
    const port = await listen((req, res) => {
      req.on('data', (c) => (seen += c));
      req.on('end', () => res.writeHead(202).end());
    });
    await send(port, toLoopback);
    expect(JSON.parse(seen)).toEqual({ a: 1 });
  });

  it('checks the address the name resolves to, also when only one of several is private', async () => {
    let hits = 0;
    const port = await listen((_req, res) => { hits += 1; res.end(); });
    const url = new URL(`https://public.example:${port}/`);
    const resolve = async () => [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.1', family: 4 }];
    expect(await failure(postJson(url, {}, NONE, { resolve }))).toEqual(['blocked_address', true]);
    expect(await failure(postJson(url, {}, NONE, { resolve: toLoopback }))).toEqual(['blocked_address', true]);
    expect(hits).toBe(0);
  });

  it('does not follow redirects and separates permanent from temporary failures', async () => {
    let status = 302;
    let hits = 0;
    const port = await listen((_req, res) => {
      hits += 1;
      res.writeHead(status, { location: '/other' }).end();
    });
    expect(await failure(send(port, toLoopback))).toEqual(['http_302', true]);
    expect(hits).toBe(1);
    status = 404;
    expect(await failure(send(port, toLoopback))).toEqual(['http_404', true]);
    status = 429;
    expect(await failure(send(port, toLoopback))).toEqual(['http_429', false]);
    status = 503;
    expect(await failure(send(port, toLoopback))).toEqual(['http_503', false]);
  });

  it('gives up on a server that never answers', async () => {
    const port = await listen(() => {});
    expect(await failure(send(port, toLoopback))).toEqual(['timeout', false]);
  });

  it('reports a refused connection without the address', async () => {
    const port = await listen(() => {});
    await new Promise((done) => server!.close(done));
    server = undefined;
    expect(await failure(send(port, toLoopback))).toEqual(['connection_failed', false]);
  });
});
