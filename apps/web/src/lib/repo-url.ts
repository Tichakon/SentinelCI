/**
 * แปลง Git repository URL (HTTPS, HTTP, SCP-style SSH หรือ ssh://)
 * เป็น URL ที่เปิดบนเบราว์เซอร์ได้อย่างปลอดภัย (http/https เท่านั้น)
 * คืนค่า null หาก URL ไม่ถูกต้องหรือใช้ scheme ที่ไม่ปลอดภัย
 */
export function toBrowsableRepoUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  // 1) http:// หรือ https://
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return null;
      }
      if (!parsed.hostname) return null;
      // ลบ credential ที่อาจติดมากับ URL
      parsed.username = '';
      parsed.password = '';
      parsed.pathname = stripGitSuffix(parsed.pathname);
      return parsed.toString().replace(/\/+$/, parsed.pathname === '/' ? '/' : '');
    } catch {
      return null;
    }
  }

  // 2) ssh://[user@]host[:port]/owner/repo[.git]
  if (/^ssh:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (!parsed.hostname) return null;
      const cleanPath = stripGitSuffix(parsed.pathname).replace(/^\/+/, '');
      if (!cleanPath) return null;
      return `https://${parsed.hostname}/${cleanPath}`;
    } catch {
      return null;
    }
  }

  // 3) SCP-style SSH เช่น git@github.com:org/repo.git
  const scpMatch = /^[^@\s/:]+@([A-Za-z0-9.-]+):(.+)$/.exec(trimmed);
  if (scpMatch) {
    const host = scpMatch[1];
    const rawPath = scpMatch[2];
    if (!host || !rawPath || host.startsWith('.') || host.endsWith('.')) {
      return null;
    }
    const cleanPath = stripGitSuffix(rawPath).replace(/^\/+/, '');
    if (!cleanPath) return null;
    return `https://${host}/${cleanPath}`;
  }

  return null;
}

function stripGitSuffix(pathname: string): string {
  return pathname.replace(/\.git$/i, '').replace(/\/+$/, '');
}
