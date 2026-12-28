'use client';

import Link from 'next/link';
import React from 'react';
import type { ScanComparison } from '@/lib/api';

export type FindingView = 'all' | 'new' | 'existing' | 'fixed' | 'uncompared';

const WARNINGS: Record<ScanComparison['warnings'][number], string> = {
  pipeline_changed: 'Pipeline ของสองสแกนไม่เหมือนกัน จำนวนที่ต่างอาจมาจากการตั้งค่า ไม่ใช่โค้ด',
  ignore_paths_changed: 'รายการ Ignore Paths ของสองสแกนไม่เหมือนกัน ช่องโหว่บางรายการอาจถูกข้ามหรือเพิ่งถูกสแกน',
};

interface Props {
  /** Undefined while loading; null when there is no earlier scan to compare with. */
  comparison: ScanComparison | null | undefined;
  view: FindingView;
  onViewChange: (view: FindingView) => void;
}

export function ScanComparisonCard({ comparison, view, onViewChange }: Props) {
  if (comparison === undefined) return null;
  if (comparison === null) {
    return (
      <p className="rounded-lg border border-slate-800 bg-surface-900 p-4 text-xs text-slate-400">
        ยังเทียบกับสแกนก่อนหน้าไม่ได้ เพราะไม่มีสแกนที่สำเร็จก่อนหน้านี้ใน branch เดียวกัน
      </p>
    );
  }
  const { counts, baseline, missingTools, olderTools, warnings } = comparison;
  const items: Array<[Exclude<FindingView, 'all'>, string, number, string]> = [
    ['new', 'ใหม่', counts.new, 'text-rose-300'],
    ['fixed', 'แก้แล้ว', counts.fixed, 'text-emerald-300'],
    ['existing', 'คงเดิม', counts.existing, 'text-slate-200'],
  ];
  if (counts.uncompared > 0) items.push(['uncompared', 'เทียบไม่ได้', counts.uncompared, 'text-amber-300']);
  return (
    <section aria-label="เทียบกับสแกนก่อนหน้า" className="rounded-lg border border-slate-800 bg-surface-900 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-white">เทียบกับสแกนก่อนหน้า</h3>
        <Link href={`/scans/${baseline.id}`} className="text-xs text-cyan-400 hover:underline">
          {new Date(baseline.createdAt).toLocaleString('th-TH')}
          {baseline.commitSha && ` · ${baseline.commitSha.slice(0, 10)}`}
        </Link>
      </div>
      <div className={`mt-3 grid gap-2 ${items.length > 3 ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'}`}>
        {items.map(([value, label, count, color]) => (
          <button
            key={value}
            type="button"
            aria-pressed={view === value}
            onClick={() => onViewChange(view === value ? 'all' : value)}
            className={`rounded-md border p-3 text-left hover:bg-surface-800 ${view === value ? 'border-cyan-500' : 'border-slate-700'}`}
          >
            <span className={`block text-xl font-bold ${color}`}>{count}</span>
            <span className="text-xs text-slate-300">{label}</span>
          </button>
        ))}
      </div>
      {missingTools.length > 0 && (
        <p className="mt-3 text-xs text-amber-200 [overflow-wrap:anywhere]">
          ไม่ได้เทียบผลของ {missingTools.map((t) => t.tool).join(', ')}{' '}
          เพราะรายงานไม่ครบในสแกนใดสแกนหนึ่ง
        </p>
      )}
      {olderTools.map((t) => (
        <p key={t.tool} className="mt-3 text-xs text-slate-300 [overflow-wrap:anywhere]">
          ผลของ {t.tool} เทียบกับ
          <Link href={`/scans/${t.scanId}`} className="text-cyan-400 hover:underline">
            สแกนที่เก่ากว่า
          </Link>{' '}
          เพราะสแกนก่อนหน้าไม่มีรายงานครบ
        </p>
      ))}
      {warnings.map((w) => (
        <p key={w} className="mt-2 text-xs text-amber-200">
          {WARNINGS[w]}
        </p>
      ))}
    </section>
  );
}
