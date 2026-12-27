import { describe, expect, it } from 'vitest';

import { describeDefectDojoCheck } from './defectdojo-check.js';

describe('describeDefectDojoCheck', () => {
  it('accepts a working token', () => {
    expect(describeDefectDojoCheck(200, '{"count":0,"results":[]}').ok).toBe(true);
  });

  // DefectDojo answers 403, not 401, for a bad token, so the status alone is not enough.
  it.each([
    [401, ''],
    [403, '{"detail":"Invalid token."}'],
    [403, '{"detail":"Authentication credentials were not provided."}'],
    [403, '{"detail":"User inactive or deleted."}'],
  ])('reports a rejected token (%i %s)', (status, body) => {
    const result = describeDefectDojoCheck(status, body);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('Token ไม่ถูกต้อง');
  });

  it('reports missing permission separately from a bad token', () => {
    const result = describeDefectDojoCheck(
      403,
      '{"detail":"You do not have permission to perform this action."}',
    );
    expect(result.ok).toBe(false);
    expect(result.message).toContain('ไม่มีสิทธิ์');
    expect(result.message).not.toContain('Token ไม่ถูกต้อง');
  });

  it('does not guess at a 403 it cannot read, and never repeats the body', () => {
    const result = describeDefectDojoCheck(403, '<html>blocked by proxy s3cret</html>');
    expect(result.ok).toBe(false);
    expect(result.message).toContain('403');
    expect(result.message).not.toContain('s3cret');
  });

  it('points at the URL on 404 and shows other statuses', () => {
    expect(describeDefectDojoCheck(404, '').message).toContain('URL');
    expect(describeDefectDojoCheck(502, '').message).toContain('502');
  });
});
