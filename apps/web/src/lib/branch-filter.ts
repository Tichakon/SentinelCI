/**
 * Helpers for BranchPicker option building, searching, and default branch selection.
 */

export function buildBranchOptions(branches: string[], currentValue: string): string[] {
  if (!currentValue || branches.includes(currentValue)) {
    return branches;
  }
  return [currentValue, ...branches];
}

export function filterBranches(options: string[], query: string): string[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) {
    return options;
  }
  return options.filter((name) => name.toLowerCase().includes(normalized));
}

export function pickPreferredBranch(branches: string[], currentValue: string): string | null {
  if (branches.length === 0) return null;
  if ((!currentValue || currentValue === 'main') && !branches.includes(currentValue)) {
    return branches.includes('master') ? 'master' : branches[0] ?? null;
  }
  return null;
}
