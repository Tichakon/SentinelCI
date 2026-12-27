import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret } from './crypto.js';
import { planVaultRotation } from './vault-rotation.js';

const OLD = 'a'.repeat(64);
const NEW = 'b'.repeat(64);
const row = (id: string, key: string, text = `secret-${id}`) => ({
  id,
  encryptedPayload: encryptSecret(text, key),
});

describe('planVaultRotation', () => {
  it('re-encrypts rows with the new key and keeps their content', () => {
    const plan = planVaultRotation([row('1', OLD), row('2', OLD)], OLD, NEW);
    expect(plan.alreadyRotated).toBe(0);
    expect(plan.updates.map((u) => u.id)).toEqual(['1', '2']);
    for (const u of plan.updates) {
      expect(decryptSecret(u.encryptedPayload, NEW)).toBe(`secret-${u.id}`);
      expect(() => decryptSecret(u.encryptedPayload, OLD)).toThrow();
    }
  });

  it('can be run again safely', () => {
    const plan = planVaultRotation([row('1', NEW), row('2', OLD)], OLD, NEW);
    expect(plan.alreadyRotated).toBe(1);
    expect(plan.updates.map((u) => u.id)).toEqual(['2']);
  });

  it('changes nothing when any row fits neither key, and names only the row', () => {
    const rows = [row('good', OLD), row('broken', 'c'.repeat(64), 'top-secret-value')];
    let message = '';
    try {
      planVaultRotation(rows, OLD, NEW);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain('broken');
    expect(message).not.toContain('good');
    expect(message).not.toContain('top-secret-value');
  });

  it('refuses identical keys', () => {
    expect(() => planVaultRotation([], OLD, OLD.toUpperCase())).toThrow(/different/);
  });
});
