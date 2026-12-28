import { describe, expect, it } from 'vitest';
import { compareFindings, type ComparableFinding } from './compare.js';
import { parseSarifSummary } from './sarif.js';

const f = (id: string, over: Partial<ComparableFinding> = {}) => ({
  id,
  tool: 'Semgrep',
  ruleId: 'xss',
  filePath: 'src/a.ts',
  title: 'XSS',
  line: 10,
  ...over,
});
const ids = (list: Array<{ id: string }>) => list.map((x) => x.id);
const side = (findings: Array<ReturnType<typeof f>>, reportedTools: string[] | null = ['Semgrep']) => ({
  findings,
  reportedTools,
});

describe('compareFindings', () => {
  it('splits findings into new, existing and fixed', () => {
    const r = compareFindings(
      side([f('a2'), f('n', { ruleId: 'sqli' })]),
      side([f('a1'), f('gone', { filePath: 'src/old.ts' })]),
    );
    expect(ids(r.added)).toEqual(['n']);
    expect(ids(r.existing)).toEqual(['a2']);
    expect(ids(r.fixed)).toEqual(['gone']);
    expect(r.missingTools).toEqual([]);
  });

  it('follows a finding whose line moved', () => {
    const r = compareFindings(side([f('b', { line: 99 })]), side([f('a')]));
    expect(ids(r.existing)).toEqual(['b']);
    expect(r.fixed).toEqual([]);
  });

  it('counts identical findings and marks the one on an unknown line as new', () => {
    const more = compareFindings(
      side([f('x', { line: 5 }), f('y', { line: 10 }), f('z', { line: 20 })]),
      side([f('p', { line: 10 }), f('q', { line: 20 })]),
    );
    expect(ids(more.added)).toEqual(['x']);
    expect(ids(more.existing).sort()).toEqual(['y', 'z']);
    const fewer = compareFindings(
      side([f('x', { line: 20 })]),
      side([f('p', { line: 10 }), f('q', { line: 20 })]),
    );
    expect(ids(fewer.fixed)).toEqual(['p']);
  });

  it('never calls a finding fixed when its tool did not run', () => {
    const r = compareFindings(side([], ['Trivy']), side([f('a')], ['Semgrep', 'Trivy']));
    expect(r.fixed).toEqual([]);
    expect(r.missingTools).toEqual([{ tool: 'Semgrep', missingIn: 'current' }]);
  });

  it('never calls a finding new when its tool did not run before', () => {
    const r = compareFindings(side([f('a')]), side([], []));
    expect(r.added).toEqual([]);
    expect(ids(r.uncompared)).toEqual(['a']);
    expect(r.missingTools).toEqual([{ tool: 'Semgrep', missingIn: 'previous' }]);
  });

  it('reports everything fixed when the tool ran and found nothing', () => {
    expect(ids(compareFindings(side([]), side([f('a')])).fixed)).toEqual(['a']);
  });

  it('treats a tool without findings as unknown for scans that did not record their tools', () => {
    const r = compareFindings(side([f('a')]), side([], null));
    expect(ids(r.uncompared)).toEqual(['a']);
    // With findings on both sides the tool evidently ran in both
    expect(ids(compareFindings(side([f('b')], null), side([f('a')], null)).existing)).toEqual(['b']);
  });

  it('does not compare a tool that delivered fewer reports than the other scan', () => {
    // Two Trivy jobs, one of which crashed
    const r = compareFindings(side([], ['Trivy']), side([f('a', { tool: 'Trivy' })], ['Trivy', 'Trivy']));
    expect(r.fixed).toEqual([]);
    expect(r.missingTools).toEqual([{ tool: 'Trivy', missingIn: 'current' }]);
    const back = compareFindings(side([f('a', { tool: 'Trivy' })], ['Trivy', 'Trivy']), side([], ['Trivy']));
    expect(back.added).toEqual([]);
    expect(ids(back.uncompared)).toEqual(['a']);
  });

  it('ignores numbers in the message of a known rule', () => {
    const r = compareFindings(
      side([f('a', { title: 'Complexity 19 to 15, lib 1.2.10' })]),
      side([f('b', { title: 'Complexity 18 to 15, lib 1.2' })]),
    );
    expect(ids(r.existing)).toEqual(['a']);
    const noRule = compareFindings(
      side([f('a', { ruleId: null, title: 'CVE-2026-1' })]),
      side([f('b', { ruleId: null, title: 'CVE-2026-2' })]),
    );
    expect(ids(noRule.added)).toEqual(['a']);
  });

  it('does not confuse missing values with text', () => {
    const r = compareFindings(
      side([f('a', { ruleId: null, title: 'x|y' })]),
      side([f('b', { ruleId: 'x', title: 'y' })]),
    );
    expect(ids(r.added)).toEqual(['a']);
  });
});

it('lists every SARIF tool, also those without results', () => {
  const run = (name: string) => ({ tool: { driver: { name } }, results: [] });
  const report = parseSarifSummary(JSON.stringify({ runs: [run('A'), run('B')] }));
  expect(report.tools).toEqual(['A', 'B']);
});
