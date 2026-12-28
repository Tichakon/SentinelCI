import { describe, expect, it, vi } from 'vitest';
import { applyConcurrency, effectiveConcurrency } from './concurrency.js';

describe('effectiveConcurrency', () => {
  it('uses the server limit until an admin sets a value', () => {
    expect(effectiveConcurrency(undefined, 2)).toBe(2);
    expect(effectiveConcurrency(null, 3)).toBe(3);
  });
  it('lets the setting lower the limit but never raise it', () => {
    expect(effectiveConcurrency(1, 4)).toBe(1);
    expect(effectiveConcurrency(4, 4)).toBe(4);
    expect(effectiveConcurrency(9, 2)).toBe(2);
  });
  it('ignores values that would stop the queue', () => {
    for (const bad of [0, -1, Number.NaN, '3' as unknown as number]) {
      expect(effectiveConcurrency(bad, 2)).toBe(2);
    }
    expect(effectiveConcurrency(1.9, 4)).toBe(1);
  });
});

describe('applyConcurrency', () => {
  it('changes the running worker only when the value differs, and survives database errors', async () => {
    const worker = { concurrency: 2 };
    const log = vi.fn();
    await applyConcurrency(worker, async () => 1, 2, log);
    expect(worker.concurrency).toBe(1);
    await applyConcurrency(worker, async () => 1, 2, log);
    expect(log).toHaveBeenCalledTimes(1);
    await applyConcurrency(worker, async () => { throw new Error('down'); }, 2, log);
    expect(worker.concurrency).toBe(1);
  });
});
