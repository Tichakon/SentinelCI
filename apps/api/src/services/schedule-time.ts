import type { ScheduleFrequency } from '@scanner/db';

export interface ScheduleTime {
  frequency: ScheduleFrequency;
  /** 0 = Sunday; only used by weekly schedules. */
  weekday: number | null;
  /** HH:MM */
  timeOfDay: string;
  timezone: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** IANA names only: offsets such as +07:00 would not follow daylight saving. */
export function isValidTimezone(name: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(name)) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/** The wall clock of `instant` in the time zone, written as if it were UTC. */
function wallClock(instant: number, timezone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
}

function toInstant(wall: number, timezone: string): number {
  const offsetAt = (instant: number) => wallClock(instant, timezone) - instant;
  const guess = wall - offsetAt(wall);
  return wall - offsetAt(guess);
}

/** First run strictly after `after`. Each local date has exactly one run, also on DST changes. */
export function nextRunAt(spec: ScheduleTime, after: Date): Date {
  const [hours = 0, minutes = 0] = spec.timeOfDay.split(':').map(Number);
  const today = Math.floor(wallClock(after.getTime(), spec.timezone) / DAY_MS) * DAY_MS;
  for (let day = 0; day <= 8; day++) {
    const date = today + day * DAY_MS;
    if (spec.frequency === 'weekly' && new Date(date).getUTCDay() !== spec.weekday) {
      continue;
    }
    const run = toInstant(date + (hours * 60 + minutes) * 60_000, spec.timezone);
    if (run > after.getTime()) {
      return new Date(run);
    }
  }
  throw new Error('No next run for this schedule');
}
