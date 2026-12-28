import type { ScanSchedule, SchedulePausedReason } from './api';

export const WEEKDAYS = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'];

export function describeTime(s: Pick<ScanSchedule, 'frequency' | 'weekday' | 'timeOfDay'>): string {
  return s.frequency === 'weekly'
    ? `ทุกวัน${WEEKDAYS[s.weekday ?? 0]} ${s.timeOfDay} น.`
    : `ทุกวัน ${s.timeOfDay} น.`;
}

/** Shown in the schedule's own time zone, which may differ from the reader's. */
export function formatInZone(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleString('th-TH', { timeZone, dateStyle: 'medium', timeStyle: 'short' });
}

export const PAUSED_REASONS: Record<SchedulePausedReason, string> = {
  user_missing: 'บัญชีของผู้รับผิดชอบถูกลบ',
  no_access: 'ผู้รับผิดชอบไม่มีสิทธิ์สั่งสแกนโปรเจกต์นี้แล้ว',
  repo_changed: 'URL ของ Repository เปลี่ยนไปหลังตั้งเวลา',
  credential_unusable: 'Credential ถูกลบ หรือผู้รับผิดชอบใช้ไม่ได้แล้ว',
  template_missing: 'Template ถูกลบ',
};

/** Every IANA zone the browser knows, plus UTC and the ones already in use. */
export function timezoneOptions(...inUse: string[]): string[] {
  return [...new Set([...Intl.supportedValuesOf('timeZone'), 'UTC', ...inUse])].filter(Boolean).sort();
}
