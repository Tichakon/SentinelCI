import { describe, expect, it } from 'vitest';
import { formatLogEvent } from './log-stream-format';

describe('formatLogEvent', () => {
  it('formats worker log event with chunk and strips trailing newline', () => {
    const raw = JSON.stringify({
      type: 'log',
      scanId: 'fe8e73c8-0000-0000-0000-000000000000',
      jobName: 'sonarqube-scan',
      stream: 'stdout',
      chunk:
        '11:00:23.096 INFO  186/471 files analyzed, current file: crmapps/views/vAccountFeeAmount.py\n',
      timestamp: '2026-12-15T11:00:23.101Z',
    });

    expect(formatLogEvent(raw)).toEqual([
      '[sonarqube-scan] 11:00:23.096 INFO  186/471 files analyzed, current file: crmapps/views/vAccountFeeAmount.py',
    ]);
  });

  it('splits multi-line chunks into separate prefixed lines and trims trailing newlines', () => {
    const raw = JSON.stringify({
      type: 'log',
      jobName: 'semgrep-sast',
      stream: 'stdout',
      chunk: 'line 1\nline 2\r\nline 3\n\n',
    });

    expect(formatLogEvent(raw)).toEqual([
      '[semgrep-sast] line 1',
      '[semgrep-sast] line 2',
      '[semgrep-sast] line 3',
    ]);
  });

  it('supports legacy line and message fields as fallback', () => {
    expect(
      formatLogEvent(JSON.stringify({ type: 'log', jobName: 'clone', line: 'Cloning...' })),
    ).toEqual(['[clone] Cloning...']);
    expect(
      formatLogEvent(JSON.stringify({ type: 'log', message: 'Hello world\n' })),
    ).toEqual(['Hello world']);
  });

  it('formats status events into readable text', () => {
    expect(
      formatLogEvent(JSON.stringify({ type: 'status', status: 'running' })),
    ).toEqual(['[status] running']);

    expect(
      formatLogEvent(
        JSON.stringify({ type: 'status', status: 'failed', error: 'Clone failed' }),
      ),
    ).toEqual(['[status] failed: Clone failed']);
  });

  it('formats job_status events with exitCode and timedOut metadata', () => {
    expect(
      formatLogEvent(
        JSON.stringify({
          type: 'job_status',
          jobName: 'trivy-fs',
          status: 'running',
        }),
      ),
    ).toEqual(['[trivy-fs] status: running']);

    expect(
      formatLogEvent(
        JSON.stringify({
          type: 'job_status',
          jobName: 'trivy-fs',
          status: 'failed',
          exitCode: 137,
          timedOut: true,
        }),
      ),
    ).toEqual(['[trivy-fs] status: failed (exit 137, timed out)']);
  });

  it('suppresses artifacts_updated events and formats dojo_synced events', () => {
    expect(
      formatLogEvent(
        JSON.stringify({ type: 'artifacts_updated', jobName: 'semgrep', count: 2 }),
      ),
    ).toEqual([]);

    expect(
      formatLogEvent(
        JSON.stringify({
          type: 'dojo_synced',
          defectdojoEngagementUrl: 'http://dojo.local/engagement/42',
        }),
      ),
    ).toEqual(['[defectdojo] Synced to DefectDojo (http://dojo.local/engagement/42)']);
  });

  it('passes through non-event JSON and plain text safely', () => {
    const unknownJson = '{"foo":"bar"}';
    expect(formatLogEvent(unknownJson)).toEqual([unknownJson]);
    expect(formatLogEvent('plain log line')).toEqual(['plain log line']);
    expect(formatLogEvent('123')).toEqual(['123']);
    expect(formatLogEvent('')).toEqual([]);
  });
});
