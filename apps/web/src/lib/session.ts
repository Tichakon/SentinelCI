const SETTINGS_PATH = '/settings';

/** Where to go back to after signing in. Only pages of this app: anything else is ignored. */
export function safeNextPath(next: string | null): string | null {
  // Browsers treat "\" like "/" and drop control characters, so "/\evil" would leave the app
  if (!next || !/^\/(?![/\\])/.test(next) || /[\u0000-\u001f\\]/.test(next)) {
    return null;
  }
  const { pathname } = new URL(next, 'http://app.invalid');
  return pathname === SETTINGS_PATH ? null : next;
}

export function expiredSessionUrl(pathname: string, search: string): string {
  const params = new URLSearchParams({ session: 'expired' });
  const next = safeNextPath(pathname + search);
  if (next) {
    params.set('next', next);
  }
  return `${SETTINGS_PATH}?${params.toString()}`;
}

export function formatRetryAfter(seconds: number): string {
  const wait = seconds < 60 ? `${Math.max(1, Math.ceil(seconds))} วินาที` : `${Math.ceil(seconds / 60)} นาที`;
  return `ลองหลายครั้งเกินไป กรุณารออีก ${wait} แล้วลองใหม่`;
}
