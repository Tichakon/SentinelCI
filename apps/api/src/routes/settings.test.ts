import { describe, expect, it } from 'vitest';
import { updatePolicySchema } from './settings.js';

describe('updatePolicySchema', () => {
  it('accepts ordinary allowlists', () => {
    const input = { imageAllowlist: ['alpine:3'], egressAllowlist: ['.github.com'] };
    expect(updatePolicySchema.parse(input)).toMatchObject(input);
  });

  it.each(['imageAllowlist', 'egressAllowlist'])('bounds the size of %s', (field) => {
    expect(updatePolicySchema.safeParse({ [field]: Array(1000).fill('a') }).success).toBe(true);
    expect(updatePolicySchema.safeParse({ [field]: Array(1001).fill('a') }).success).toBe(false);
    expect(updatePolicySchema.safeParse({ [field]: ['a'.repeat(513)] }).success).toBe(false);
  });
});
