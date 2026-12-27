import { isIPv6 } from 'node:net';
import { Redis } from 'ioredis';

export interface AttemptRule {
  key: string;
  limit: number;
  windowSec: number;
}

export interface AttemptResult {
  allowed: boolean;
  /** Seconds until the window ends; only meaningful when not allowed. */
  retryAfterSec: number;
}

export interface AttemptStore {
  /** Atomically counts one attempt unless the limit is reached. The window never gets extended. */
  hit(rule: AttemptRule): Promise<AttemptResult>;
  refund(key: string): Promise<void>;
  clear(key: string): Promise<void>;
}

export function createAttemptLimiter(store: AttemptStore) {
  return {
    /**
     * Counts one attempt against every rule before the work starts, so parallel requests cannot
     * slip past the limit. When a rule blocks, the others get their count back.
     */
    async take(rules: AttemptRule[]): Promise<AttemptResult> {
      const counted: string[] = [];
      for (const rule of rules) {
        const result = await store.hit(rule);
        if (!result.allowed) {
          await Promise.all(counted.map((key) => store.refund(key)));
          return result;
        }
        counted.push(rule.key);
      }
      return { allowed: true, retryAfterSec: 0 };
    },
    async refund(keys: string[]): Promise<void> {
      await Promise.all(keys.map((key) => store.refund(key)));
    },
    async clear(keys: string[]): Promise<void> {
      await Promise.all(keys.map((key) => store.clear(key)));
    },
  };
}

export type AttemptLimiter = ReturnType<typeof createAttemptLimiter>;

const MAX_MEMORY_KEYS = 10_000;

export function createMemoryAttemptStore(now: () => number = Date.now): AttemptStore {
  const entries = new Map<string, { count: number; expiresAt: number }>();

  function live(key: string) {
    const entry = entries.get(key);
    if (entry && entry.expiresAt <= now()) {
      entries.delete(key);
      return undefined;
    }
    return entry;
  }

  function makeRoom(): void {
    if (entries.size < MAX_MEMORY_KEYS) return;
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= now()) entries.delete(key);
    }
    // Still full: drop the oldest entries, Map keeps insertion order
    for (const key of entries.keys()) {
      if (entries.size < MAX_MEMORY_KEYS) break;
      entries.delete(key);
    }
  }

  return {
    async hit({ key, limit, windowSec }) {
      let entry = live(key);
      if (!entry) {
        makeRoom();
        entry = { count: 0, expiresAt: now() + windowSec * 1000 };
        entries.set(key, entry);
      }
      if (entry.count >= limit) {
        return {
          allowed: false,
          retryAfterSec: Math.max(1, Math.ceil((entry.expiresAt - now()) / 1000)),
        };
      }
      entry.count += 1;
      return { allowed: true, retryAfterSec: 0 };
    },
    async refund(key) {
      const entry = live(key);
      if (entry && entry.count > 0) entry.count -= 1;
    },
    async clear(key) {
      entries.delete(key);
    },
  };
}

const HIT_SCRIPT = `
local count = tonumber(redis.call('GET', KEYS[1]) or '0')
if count >= tonumber(ARGV[1]) then
  local ttl = redis.call('TTL', KEYS[1])
  if ttl < 0 then
    redis.call('EXPIRE', KEYS[1], ARGV[2])
    ttl = tonumber(ARGV[2])
  end
  return {0, ttl}
end
if redis.call('INCR', KEYS[1]) == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[2])
end
return {1, 0}`;

const REFUND_SCRIPT = `
if tonumber(redis.call('GET', KEYS[1]) or '0') > 0 then
  redis.call('DECR', KEYS[1])
end
return 0`;

const KEY_PREFIX = 'attempts:';

/** Shared between API instances and kept across restarts. */
export function createRedisAttemptStore(redisUrl: string): AttemptStore & { close(): void } {
  // Own connection that fails fast: signing in must not hang while Redis is away
  const redis = new Redis(redisUrl, {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    commandTimeout: 1000,
  });
  redis.on('error', () => {
    // Commands reject on their own; withFallback takes over
  });

  return {
    async hit({ key, limit, windowSec }) {
      const [allowed, ttl] = (await redis.eval(
        HIT_SCRIPT,
        1,
        KEY_PREFIX + key,
        limit,
        windowSec,
      )) as [number, number];
      return { allowed: allowed === 1, retryAfterSec: allowed === 1 ? 0 : Math.max(1, ttl) };
    },
    async refund(key) {
      await redis.eval(REFUND_SCRIPT, 1, KEY_PREFIX + key);
    },
    async clear(key) {
      await redis.del(KEY_PREFIX + key);
    },
    close() {
      redis.disconnect();
    },
  };
}

/** Uses `backup` whenever `primary` fails, so an outage never switches the limits off. */
export function withFallback(primary: AttemptStore, backup: AttemptStore): AttemptStore {
  return {
    hit: (rule) => primary.hit(rule).catch(() => backup.hit(rule)),
    refund: (key) => primary.refund(key).catch(() => backup.refund(key)),
    clear: (key) => primary.clear(key).catch(() => backup.clear(key)),
  };
}

/** Groups addresses one client controls: a whole /64 for IPv6, the plain address for IPv4. */
export function ipBucket(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) {
    return mapped[1]!;
  }
  const address = ip.split('%')[0]!;
  if (!isIPv6(address)) {
    return ip;
  }
  const [head = '', tail] = address.toLowerCase().split('::');
  const groups = head ? head.split(':') : [];
  if (tail !== undefined) {
    const tailGroups = tail ? tail.split(':') : [];
    while (groups.length + tailGroups.length < 8) groups.push('0');
    groups.push(...tailGroups);
  }
  return `${groups
    .slice(0, 4)
    .map((g) => Number.parseInt(g, 16).toString(16))
    .join(':')}::/64`;
}
