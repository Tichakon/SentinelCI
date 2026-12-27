import { describe, expect, it } from 'vitest';
import { findDuplicateKeys } from './scanner-secrets';

describe('findDuplicateKeys', () => {
  it('reports only variables set by more than one secret', () => {
    expect(
      findDuplicateKeys([
        { name: 'A', keys: ['TOKEN', 'URL'] },
        { name: 'B', keys: ['TOKEN'] },
        { name: 'C', keys: ['OTHER'] },
      ]),
    ).toEqual([{ key: 'TOKEN', names: ['A', 'B'] }]);
    expect(findDuplicateKeys([])).toEqual([]);
  });
});
