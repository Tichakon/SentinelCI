import { describe, expect, it } from 'vitest';
import {
  extractSonarQubeUrlFromLog,
  rewriteSonarQubeUrl,
} from './sonarqube.js';

describe('extractSonarQubeUrlFromLog', () => {
  it('extracts dashboard URL from ANALYSIS SUCCESSFUL line and rewrites internal host', () => {
    const log = [
      'INFO: Analysis report uploaded in 215ms',
      'INFO: ANALYSIS SUCCESSFUL, you can find the results at: http://sonarqube:9000/dashboard?id=my-app',
      'INFO: Note that you will be able to access the updated dashboard once the server has processed the submitted analysis report',
      'INFO: More about the report processing at http://sonarqube:9000/api/ce/task?id=AY123456',
    ].join('\n');

    expect(extractSonarQubeUrlFromLog(log, 'http://localhost:9000')).toBe(
      'http://localhost:9000/dashboard?id=my-app',
    );
  });

  it('preserves SonarCloud and external HTTPS URLs without rewriting', () => {
    const log =
      'INFO: ANALYSIS SUCCESSFUL, you can browse https://sonarcloud.io/dashboard?id=org_repo&branch=main';

    expect(extractSonarQubeUrlFromLog(log, 'http://localhost:9000')).toBe(
      'https://sonarcloud.io/dashboard?id=org_repo&branch=main',
    );
  });

  it('falls back to "More about the report processing at" when dashboard URL is absent', () => {
    const log =
      'INFO: More about the report processing at http://sonarqube:9000/api/ce/task?id=AY999';

    expect(extractSonarQubeUrlFromLog(log, 'http://localhost:9000')).toBe(
      'http://localhost:9000/api/ce/task?id=AY999',
    );
  });

  it('rejects dangerous URL schemes like javascript: or file:', () => {
    const jsLog =
      'INFO: ANALYSIS SUCCESSFUL, you can find the results at: javascript:alert(1)';
    const fileLog =
      'INFO: ANALYSIS SUCCESSFUL, you can find the results at: file:///etc/passwd';

    expect(extractSonarQubeUrlFromLog(jsLog, 'http://localhost:9000')).toBeNull();
    expect(extractSonarQubeUrlFromLog(fileLog, 'http://localhost:9000')).toBeNull();
  });

  it('restores the masked SonarQube host using the known SONAR_HOST_URL (the host is masked as a secret value in logs)', () => {
    const log =
      'INFO: ANALYSIS SUCCESSFUL, you can find the results at: [MASKED]/dashboard?id=my-app';

    expect(
      extractSonarQubeUrlFromLog(log, 'http://localhost:9000', 'http://sonarqube:9000'),
    ).toBe('http://localhost:9000/dashboard?id=my-app');
  });

  it('does not restore masked values when no host hint is given', () => {
    const log =
      'INFO: ANALYSIS SUCCESSFUL, you can find the results at: [MASKED]/dashboard?id=my-app';

    expect(extractSonarQubeUrlFromLog(log, 'http://localhost:9000')).toBeNull();
  });

  it('returns null when log does not contain a SonarQube URL', () => {
    expect(extractSonarQubeUrlFromLog('INFO: Just some random log\n', 'http://localhost:9000')).toBeNull();
  });
});

describe('rewriteSonarQubeUrl', () => {
  it('rewrites internal sonarqube:9000 origin to configured public URL with base path', () => {
    expect(
      rewriteSonarQubeUrl(
        'http://sonarqube:9000/dashboard?id=demo',
        'https://sonar.company.local/sonar',
      ),
    ).toBe('https://sonar.company.local/sonar/dashboard?id=demo');
  });

  it('returns null for invalid public URL or non-http(s) raw URL', () => {
    expect(rewriteSonarQubeUrl('data:text/html,hi', 'http://localhost:9000')).toBeNull();
    expect(rewriteSonarQubeUrl('http://sonarqube:9000/dashboard?id=demo', 'javascript:alert(1)')).toBeNull();
  });
});
