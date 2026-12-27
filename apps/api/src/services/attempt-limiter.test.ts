import { describe, expect, it } from 'vitest';
import {
  createAttemptLimiter,
  createMemoryAttemptStore,
  ipBucket,
  withFallback,
  type AttemptStore,
} from './attempt-limiter.js';

function clock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (sec: number) => (now += sec * 1000) };
}

const RULE = { limit: 3, windowSec: 60 };

describe('attempt limiter', () => {
  it('blocks after the limit and recovers when the window ends', async () => {
    const t = clock();
    const limiter = createAttemptLimiter(createMemoryAttemptStore(t.now));
    for (let i = 0; i < 3; i++) {
      expect((await limiter.take([{ key: 'k', ...RULE }])).allowed).toBe(true);
    }
    t.advance(20);
    expect(await limiter.take([{ key: 'k', ...RULE }])).toMatchObject({
      allowed: false,
      retryAfterSec: 40,
    });
    // Trying while blocked must not extend the block
    t.advance(41);
    expect((await limiter.take([{ key: 'k', ...RULE }])).allowed).toBe(true);
  });

  it('counts parallel attempts before any of them finishes', async () => {
    const limiter = createAttemptLimiter(createMemoryAttemptStore());
    const res = await Promise.all(
      Array.from({ length: 10 }, () => limiter.take([{ key: 'k', ...RULE }])),
    );
    expect(res.filter((r) => r.allowed)).toHaveLength(3);
  });

  it('gives a successful attempt back and clears keys on request', async () => {
    const limiter = createAttemptLimiter(createMemoryAttemptStore());
    for (let i = 0; i < 10; i++) {
      const res = await limiter.take([{ key: 'ip', ...RULE }]);
      expect(res.allowed).toBe(true);
      await limiter.refund(['ip']);
    }
    for (let i = 0; i < 4; i++) await limiter.take([{ key: 'pair', ...RULE }]);
    await limiter.clear(['pair']);
    expect((await limiter.take([{ key: 'pair', ...RULE }])).allowed).toBe(true);
  });

  it('keeps limiting in memory when the shared store is down', async () => {
    const broken: AttemptStore = {
      hit: () => Promise.reject(new Error('redis down')),
      refund: () => Promise.reject(new Error('redis down')),
      clear: () => Promise.reject(new Error('redis down')),
    };
    const limiter = createAttemptLimiter(withFallback(broken, createMemoryAttemptStore()));
    const res = [];
    for (let i = 0; i < 4; i++) res.push((await limiter.take([{ key: 'k', ...RULE }])).allowed);
    expect(res).toEqual([true, true, true, false]);
    await expect(limiter.refund(['k'])).resolves.toBeUndefined();
  });

  it('groups IPv6 clients by /64 and unwraps mapped IPv4', () => {
    expect(ipBucket('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(ipBucket('203.0.113.9')).toBe('203.0.113.9');
    expect(ipBucket('2001:db8:1:2:aaaa::1')).toBe(ipBucket('2001:db8:1:2:bbbb:0:0:2'));
    expect(ipBucket('2001:db8:1:2::1')).not.toBe(ipBucket('2001:db8:1:3::1'));
    expect(ipBucket('2001:db8::1')).toBe(ipBucket('2001:db8:0:0:5::1'));
  });
});
