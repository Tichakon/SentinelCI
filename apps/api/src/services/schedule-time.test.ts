import { describe, expect, it } from 'vitest';
import { isValidTimezone, nextRunAt } from './schedule-time.js';

const at = (iso: string) => new Date(iso);
const next = (spec: Partial<Parameters<typeof nextRunAt>[0]>, after: string) =>
  nextRunAt(
    { frequency: 'daily', weekday: null, timeOfDay: '02:00', timezone: 'Asia/Bangkok', ...spec },
    at(after),
  ).toISOString();

describe('nextRunAt', () => {
  it('uses the local time of the time zone', () => {
    // 02:00 in Bangkok is 19:00 UTC the day before
    expect(next({}, '2026-12-29T18:59:00Z')).toBe('2026-12-29T19:00:00.000Z');
    expect(next({ timezone: 'UTC' }, '2026-12-29T18:59:00Z')).toBe('2026-12-30T02:00:00.000Z');
  });

  it('never returns the moment it was called at', () => {
    expect(next({}, '2026-12-29T19:00:00Z')).toBe('2026-12-30T19:00:00.000Z');
  });

  it('finds the weekday in the local calendar, not in UTC', () => {
    // Tuesday 29 Dec 18:00 UTC is already Wednesday in Bangkok
    const weekly = { frequency: 'weekly' as const, timeOfDay: '03:30' };
    expect(next({ ...weekly, weekday: 3 }, '2026-12-29T18:00:00Z')).toBe('2026-12-29T20:30:00.000Z');
    expect(next({ ...weekly, weekday: 3 }, '2026-12-29T21:00:00Z')).toBe('2027-01-05T20:30:00.000Z');
    expect(next({ ...weekly, weekday: 0 }, '2026-12-29T18:00:00Z')).toBe('2027-01-02T20:30:00.000Z');
  });

  it('keeps the local time across daylight saving changes', () => {
    const ny = { timezone: 'America/New_York', timeOfDay: '09:00' };
    expect(next(ny, '2026-03-07T15:00:00Z')).toBe('2026-03-08T13:00:00.000Z');
    expect(next(ny, '2026-10-31T14:00:00Z')).toBe('2026-11-01T14:00:00.000Z');
  });

  it('runs once on days where the time is skipped or repeated', () => {
    const ny = { timezone: 'America/New_York' };
    // 02:30 does not exist on 8 March 2026
    const skipped = next({ ...ny, timeOfDay: '02:30' }, '2026-03-08T05:00:00Z');
    expect(skipped.slice(0, 10)).toBe('2026-03-08');
    expect(next({ ...ny, timeOfDay: '02:30' }, skipped)).toBe('2026-03-09T06:30:00.000Z');
    // 01:30 happens twice on 1 November 2026
    const first = next({ ...ny, timeOfDay: '01:30' }, '2026-11-01T04:00:00Z');
    expect(next({ ...ny, timeOfDay: '01:30' }, first)).toBe('2026-11-02T06:30:00.000Z');
  });
});

it('checks time zone names', () => {
  expect(isValidTimezone('Asia/Bangkok')).toBe(true);
  expect(isValidTimezone('UTC')).toBe(true);
  for (const bad of ['', 'Mars/Base', '+07:00', 'Asia/Bangkok; drop']) expect(isValidTimezone(bad)).toBe(false);
});
