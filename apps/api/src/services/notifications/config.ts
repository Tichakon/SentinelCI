export interface NotificationConfig {
  /** Null: email channels are switched off. */
  smtp: {
    host: string;
    port: number;
    secure: boolean;
    user: string | null;
    password: string | null;
    from: string;
  } | null;
  /** Address users open the web app at; used for links in messages. */
  webPublicUrl: string;
  internalHosts: ReadonlySet<string>;
  /** Empty: any recipient. */
  emailDomains: ReadonlySet<string>;
}

const list = (raw: string | undefined) =>
  new Set((raw ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));

export function loadNotificationConfig(env: Record<string, string | undefined>): NotificationConfig {
  const host = env.SMTP_HOST?.trim();
  const port = Number(env.SMTP_PORT?.trim() || 587);
  if (host && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    throw new Error('Invalid SMTP_PORT');
  }
  const from = env.SMTP_FROM?.trim();
  if (host && !from) {
    throw new Error('SMTP_FROM is required when SMTP_HOST is set');
  }
  return {
    smtp: host
      ? {
          host,
          port,
          secure: env.SMTP_SECURE?.trim().toLowerCase() === 'true',
          user: env.SMTP_USER?.trim() || null,
          password: env.SMTP_PASSWORD || null,
          from: from!,
        }
      : null,
    webPublicUrl: (env.WEB_PUBLIC_URL?.trim() || 'http://localhost:3010').replace(/\/+$/, ''),
    internalHosts: list(env.NOTIFY_INTERNAL_HOSTS),
    emailDomains: list(env.NOTIFY_EMAIL_DOMAINS),
  };
}
