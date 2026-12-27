import { credentials, encryptSecret, type Database } from '@scanner/db';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveScanSecrets } from './scan-secrets.js';

const KEY = 'ab'.repeat(32);
const USER_A = '00000000-0000-4000-8000-00000000000a';
const USER_B = '00000000-0000-4000-8000-00000000000b';

interface Row {
  id: string;
  name: string;
  type: string;
  encryptedPayload: string;
  createdBy: string | null;
}

function row(id: string, type: string, payload: unknown, createdBy: string | null): Row {
  const plain = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return { id, name: `cred ${id}`, type, encryptedPayload: encryptSecret(plain, KEY), createdBy };
}

/** Returns every row whatever the WHERE clause is, so the in-process filter is tested on its own. */
function fakeDb(rows: Row[]) {
  const captured: { where?: SQL } = {};
  const db = {
    select: () => ({
      from: (table: unknown) => {
        expect(table).toBe(credentials);
        return {
          where: (cond: SQL) => {
            captured.where = cond;
            return { orderBy: async () => rows };
          },
        };
      },
    }),
  } as unknown as Database;
  return { db, captured };
}

const rows = [
  row('sonar-a', 'scanner_secret', { SONAR_TOKEN: 'token-of-user-a' }, USER_A),
  row('sonar-b', 'scanner_secret', { SONAR_TOKEN: 'token-of-user-b' }, USER_B),
  row('orphan', 'scanner_secret', { ORPHAN_TOKEN: 'token-of-nobody' }, null),
  row('dojo', 'scanner_secret', { apiToken: 'dojo-api-token' }, USER_A),
  row('pat-a', 'git_pat', { token: 'git-token-a' }, USER_A),
  row('pat-b', 'git_pat', { token: 'git-token-b' }, USER_B),
];

describe('resolveScanSecrets', () => {
  afterEach(() => vi.restoreAllMocks());

  it('injects only scanner secrets owned by the user who created the scan', async () => {
    const a = await resolveScanSecrets(fakeDb(rows).db, {
      vaultMasterKey: KEY,
      scanOwnerId: USER_A,
      dojoCredentialId: 'dojo',
    });
    const b = await resolveScanSecrets(fakeDb(rows).db, {
      vaultMasterKey: KEY,
      scanOwnerId: USER_B,
      dojoCredentialId: 'dojo',
    });
    expect(a.scannerEnv).toEqual({ SONAR_TOKEN: 'token-of-user-a' });
    expect(b.scannerEnv).toEqual({ SONAR_TOKEN: 'token-of-user-b' });
  });

  it.each([null, undefined, ''])('injects nothing when the scan has no owner (%s)', async (owner) => {
    const res = await resolveScanSecrets(fakeDb(rows).db, {
      vaultMasterKey: KEY,
      scanOwnerId: owner,
    });
    expect(res.scannerEnv).toEqual({});
  });

  it('never injects the DefectDojo integration credential, but still masks its token', async () => {
    const res = await resolveScanSecrets(fakeDb(rows).db, {
      vaultMasterKey: KEY,
      scanOwnerId: USER_A,
      dojoCredentialId: 'dojo',
    });
    expect(Object.values(res.scannerEnv)).not.toContain('dojo-api-token');
    expect(res.secretsToMask).toContain('dojo-api-token');
  });

  it('uses only the git credential selected for the scan', async () => {
    const res = await resolveScanSecrets(fakeDb(rows).db, {
      vaultMasterKey: KEY,
      scanOwnerId: USER_A,
      scanCredentialId: 'pat-a',
    });
    expect(res.gitCreds).toMatchObject({ type: 'git_pat', token: 'git-token-a' });
    expect(res.secretsToMask).toEqual(expect.arrayContaining(['git-token-a', 'token-of-user-a']));
    expect(res.secretsToMask).not.toContain('git-token-b');
  });

  it('does not inject another user\'s scanner secret passed as the scan credential', async () => {
    const res = await resolveScanSecrets(fakeDb(rows).db, {
      vaultMasterKey: KEY,
      scanOwnerId: USER_B,
      scanCredentialId: 'sonar-a',
    });
    expect(res.scannerEnv).toEqual({ SONAR_TOKEN: 'token-of-user-b' });
  });

  it('derives the env name from the credential name for plain-text secrets', async () => {
    const res = await resolveScanSecrets(
      fakeDb([{ ...row('x', 'scanner_secret', 'plain-value', USER_A), name: 'my token' }]).db,
      { vaultMasterKey: KEY, scanOwnerId: USER_A },
    );
    expect(res.scannerEnv).toEqual({ MY_TOKEN: 'plain-value' });
  });

  it('filters by owner in the database query as well', async () => {
    const { db, captured } = fakeDb([]);
    await resolveScanSecrets(db, { vaultMasterKey: KEY, scanOwnerId: USER_A });
    const query = new PgDialect().sqlToQuery(captured.where!);
    expect(query.sql).toContain('"created_by" = ');
    expect(query.params).toEqual(expect.arrayContaining(['scanner_secret', USER_A]));
  });

  it('skips undecryptable credentials without logging the secret', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const bad = { ...row('bad', 'scanner_secret', 'zzz', USER_A), encryptedPayload: 'broken' };
    const res = await resolveScanSecrets(fakeDb([bad, rows[0]!]).db, {
      vaultMasterKey: KEY,
      scanOwnerId: USER_A,
    });
    expect(res.scannerEnv).toEqual({ SONAR_TOKEN: 'token-of-user-a' });
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0])).not.toContain('broken');
  });
});
