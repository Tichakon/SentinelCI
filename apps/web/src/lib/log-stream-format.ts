export interface RawLogEvent {
  type?: string;
  jobName?: string;
  stream?: string;
  chunk?: string;
  line?: string;
  message?: string;
  status?: string;
  error?: string;
  exitCode?: number | null;
  timedOut?: boolean;
  defectdojoEngagementUrl?: string | null;
}

/**
 * Splits a text chunk into individual lines, stripping trailing empty lines
 * produced by trailing newlines (e.g. "foo\n" -> ["foo"]).
 */
function splitChunkLines(text: string): string[] {
  const normalized = text.replace(/\r\n/g, '\n');
  const parts = normalized.split('\n');
  while (parts.length > 0 && parts[parts.length - 1] === '') {
    parts.pop();
  }
  return parts;
}

/**
 * Formats a raw SSE message from `/api/scans/:id/logs/stream` into human-readable
 * log lines. Returns an empty array for events that should not be printed
 * (such as `artifacts_updated` or empty chunks).
 */
export function formatLogEvent(raw: string): string[] {
  if (!raw) return [];

  let parsed: RawLogEvent;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return [raw];
    }
    parsed = value as RawLogEvent;
  } catch {
    return [raw];
  }

  if (parsed.type === 'artifacts_updated') {
    return [];
  }

  const prefix = parsed.jobName ? `[${parsed.jobName}] ` : '';

  if (parsed.type === 'log') {
    const text =
      typeof parsed.chunk === 'string'
        ? parsed.chunk
        : typeof parsed.line === 'string'
          ? parsed.line
          : typeof parsed.message === 'string'
            ? parsed.message
            : null;
    if (text === null) return [];
    return splitChunkLines(text).map((line) => `${prefix}${line}`);
  }

  if (parsed.type === 'status') {
    const statusText = parsed.status ?? 'unknown';
    const detail = parsed.error ? `: ${parsed.error}` : '';
    return [`[status] ${statusText}${detail}`];
  }

  if (parsed.type === 'job_status') {
    const statusText = parsed.status ?? 'unknown';
    const meta: string[] = [];
    if (typeof parsed.exitCode === 'number') {
      meta.push(`exit ${parsed.exitCode}`);
    }
    if (parsed.timedOut) {
      meta.push('timed out');
    }
    const suffix = meta.length > 0 ? ` (${meta.join(', ')})` : '';
    return [`${prefix}status: ${statusText}${suffix}`];
  }

  if (parsed.type === 'dojo_synced') {
    const urlPart = parsed.defectdojoEngagementUrl ? ` (${parsed.defectdojoEngagementUrl})` : '';
    return [`[defectdojo] Synced to DefectDojo${urlPart}`];
  }

  // Fallback for legacy or unknown JSON payloads that carry chunk/line/message
  const fallbackText =
    typeof parsed.chunk === 'string'
      ? parsed.chunk
      : typeof parsed.line === 'string'
        ? parsed.line
        : typeof parsed.message === 'string'
          ? parsed.message
          : null;

  if (fallbackText !== null) {
    return splitChunkLines(fallbackText).map((line) => `${prefix}${line}`);
  }

  return [`${prefix}${raw}`];
}
