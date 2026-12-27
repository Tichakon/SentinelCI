const INTERNAL_SONARQUBE_HOSTS = new Set(['sonarqube', 'sonarqube:9000']);

const DASHBOARD_PATTERNS: RegExp[] = [
  /ANALYSIS SUCCESSFUL,\s+you can (?:find the results at:|browse)\s*(\S+)/i,
  /More about the report processing at\s+(\S+)/i,
];

function isSafeHttpUrl(url: URL): boolean {
  return url.protocol === 'http:' || url.protocol === 'https:';
}

export function rewriteSonarQubeUrl(
  rawUrl: string,
  publicBaseUrl = 'http://localhost:9000',
): string | null {
  const cleaned = rawUrl.trim().replace(/[),.;]+$/, '');
  if (!cleaned) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return null;
  }

  if (!isSafeHttpUrl(parsed)) {
    return null;
  }

  if (
    INTERNAL_SONARQUBE_HOSTS.has(parsed.hostname.toLowerCase()) ||
    INTERNAL_SONARQUBE_HOSTS.has(parsed.host.toLowerCase())
  ) {
    let publicParsed: URL;
    try {
      publicParsed = new URL(publicBaseUrl.trim());
    } catch {
      return null;
    }
    if (!isSafeHttpUrl(publicParsed)) {
      return null;
    }

    const basePath = publicParsed.pathname.replace(/\/+$/, '');
    const targetPath = parsed.pathname.startsWith('/')
      ? parsed.pathname
      : `/${parsed.pathname}`;

    return `${publicParsed.origin}${basePath}${targetPath}${parsed.search}${parsed.hash}`;
  }

  return parsed.toString();
}

const MASKED_TOKEN = '[MASKED]';

/**
 * @param internalHostHint The SONAR_HOST_URL the job was given. Worker masks every scanner_secret
 * value in logs, including this URL, so a masked prefix is restored from this known value.
 */
export function extractSonarQubeUrlFromLog(
  log: string,
  publicBaseUrl = 'http://localhost:9000',
  internalHostHint?: string,
): string | null {
  if (!log) {
    return null;
  }

  for (const pattern of DASHBOARD_PATTERNS) {
    const match = pattern.exec(log);
    if (!match?.[1]) {
      continue;
    }

    let raw = match[1];
    if (raw.startsWith(MASKED_TOKEN)) {
      if (!internalHostHint) {
        return null;
      }
      raw = internalHostHint.replace(/\/+$/, '') + raw.slice(MASKED_TOKEN.length);
    }
    return rewriteSonarQubeUrl(raw, publicBaseUrl);
  }

  return null;
}
