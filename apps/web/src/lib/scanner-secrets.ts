/** Variables that more than one of the given secrets would set; the API refuses to save those. */
export function findDuplicateKeys(
  secrets: Array<{ name: string; keys: string[] }>,
): Array<{ key: string; names: string[] }> {
  const byKey = new Map<string, string[]>();
  for (const { name, keys } of secrets) {
    for (const key of keys) {
      byKey.set(key, [...(byKey.get(key) ?? []), name]);
    }
  }
  return [...byKey].filter(([, names]) => names.length > 1).map(([key, names]) => ({ key, names }));
}
