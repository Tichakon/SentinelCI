'use client';

import React, { useState } from 'react';
import type { ScanReadinessCheck, ScanReadinessReport } from '@/lib/api';

const STACK_LABELS: Record<string, string> = { nodejs: 'Node.js', python: 'Python', docker: 'Docker' };

const RULE_TEXT: Record<string, { name: string; problem: string; fix: React.ReactNode }> = {
  'node-lockfile': {
    name: 'lockfile ของ Node.js',
    problem: 'ไม่มี lockfile ผลตรวจช่องโหว่อาจไม่ครบ',
    fix: (
      <>
        รัน <Code>npm install</Code> แล้ว commit <Code>package-lock.json</Code> (หรือไฟล์ของ yarn, pnpm, bun)
      </>
    ),
  },
  'python-pinned': {
    name: 'เวอร์ชันแพ็กเกจ Python',
    problem: 'ไม่ได้ล็อกเวอร์ชันแพ็กเกจ Python ผลตรวจช่องโหว่อาจไม่ครบ',
    fix: (
      <>
        ระบุเวอร์ชันแบบ <Code>ชื่อแพ็กเกจ==1.2.3</Code> ให้ครบ หรือ commit <Code>uv.lock</Code> /{' '}
        <Code>poetry.lock</Code>
      </>
    ),
  },
  'env-file': {
    name: 'ไฟล์ .env ใน repo',
    problem: 'มีไฟล์ .env อยู่ใน repo',
    fix: (
      <>
        ถ้ามีค่าลับ ให้เปลี่ยนค่านั้นก่อน แล้วรัน <Code>git rm --cached</Code> และเพิ่มชื่อไฟล์ใน{' '}
        <Code>.gitignore</Code> (ค่าเดิมยังอยู่ในประวัติ Git)
      </>
    ),
  },
  gitignore: {
    name: '.gitignore',
    problem: 'ไม่มี .gitignore',
    fix: 'เพิ่มไฟล์นี้ที่โฟลเดอร์แรกของ repo เพื่อกันไฟล์ลับและไฟล์ชั่วคราวหลุดขึ้น Git',
  },
  dockerignore: {
    name: '.dockerignore',
    problem: 'ไม่มี .dockerignore',
    fix: 'เพิ่มไฟล์นี้เพื่อไม่ให้ไฟล์ลับและไฟล์ที่ไม่ใช้ติดเข้าไปใน image',
  },
};

const VISIBLE_PATHS = 3;

function Code({ children }: { children: React.ReactNode }) {
  return (
    <code className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-cyan-200 [overflow-wrap:anywhere]">
      {children}
    </code>
  );
}

function FailedCheck({ check }: { check: ScanReadinessCheck }) {
  const [showAllPaths, setShowAllPaths] = useState(false);
  const text = RULE_TEXT[check.id];
  const important = check.severity === 'important';
  const paths = showAllPaths ? check.paths : check.paths.slice(0, VISIBLE_PATHS);
  const unlisted = check.pathCount - check.paths.length;

  return (
    <li className="flex gap-3 border-t border-slate-800 py-3 text-xs">
      <span
        className={`mt-0.5 h-fit shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ${
          important
            ? 'bg-rose-500/20 text-rose-300 ring-rose-500/40'
            : 'bg-amber-500/20 text-amber-300 ring-amber-500/40'
        }`}
      >
        {important ? 'สำคัญ' : 'แนะนำ'}
      </span>
      <div className="min-w-0 flex-1 space-y-1 leading-relaxed text-slate-300">
        <p className="font-medium text-slate-100">{text?.problem ?? check.id}</p>
        {text && <p>{text.fix}</p>}
        {check.id !== 'gitignore' && (
          <p className="flex flex-wrap items-center gap-1.5 text-slate-400">
            ที่
            {paths.map((path) => (
              <Code key={path}>{path}</Code>
            ))}
            {!showAllPaths && check.paths.length > VISIBLE_PATHS && (
              <button
                type="button"
                onClick={() => setShowAllPaths(true)}
                className="text-cyan-300 underline-offset-2 hover:underline"
              >
                อีก {check.pathCount - VISIBLE_PATHS} ไฟล์
              </button>
            )}
            {(showAllPaths || check.paths.length <= VISIBLE_PATHS) && unlisted > 0 && (
              <span>และอีก {unlisted} ไฟล์</span>
            )}
          </p>
        )}
      </div>
    </li>
  );
}

export function ReadinessCard({ report }: { report: ScanReadinessReport }) {
  const [showRest, setShowRest] = useState(false);
  const failed = report.checks
    .filter((c) => c.status === 'fail')
    .sort((a, b) => Number(b.severity === 'important') - Number(a.severity === 'important'));
  const rest = report.checks.filter((c) => c.status !== 'fail');
  const stacks = report.stacks.map((s) => STACK_LABELS[s] ?? s).join(', ');

  return (
    <div className="rounded-lg border border-slate-800 bg-surface-900 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-white">ความพร้อมของโปรเจกต์</h2>
          <p className="mt-0.5 text-xs text-slate-400">
            {stacks ? `พบ ${stacks}` : 'ไม่พบ Node.js, Python หรือ Docker'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {report.counts.important > 0 && (
            <span className="rounded-full bg-rose-500/20 px-2.5 py-0.5 text-xs font-medium text-rose-300 ring-1 ring-rose-500/40">
              สำคัญ {report.counts.important}
            </span>
          )}
          {report.counts.recommended > 0 && (
            <span className="rounded-full bg-amber-500/20 px-2.5 py-0.5 text-xs font-medium text-amber-300 ring-1 ring-amber-500/40">
              แนะนำ {report.counts.recommended}
            </span>
          )}
          {failed.length === 0 && (
            <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-300 ring-1 ring-emerald-500/40">
              ไม่มีอะไรต้องแก้
            </span>
          )}
        </div>
      </div>

      {failed.length > 0 && (
        <ul className="mt-3">
          {failed.map((check) => (
            <FailedCheck key={check.id} check={check} />
          ))}
        </ul>
      )}

      {rest.length > 0 && (
        <div className={`text-xs text-slate-400 ${failed.length > 0 ? 'border-t border-slate-800 pt-3' : 'mt-2'}`}>
          ผ่าน {report.counts.pass} ข้อ
          {report.counts.na > 0 && ` · ไม่เกี่ยวข้อง ${report.counts.na} ข้อ`}{' '}
          <button
            type="button"
            aria-expanded={showRest}
            onClick={() => setShowRest((v) => !v)}
            className="ml-1 text-cyan-300 underline-offset-2 hover:underline"
          >
            {showRest ? 'ซ่อน' : 'ดูทั้งหมด'}
          </button>
          {showRest && (
            <ul className="mt-2 space-y-1">
              {rest.map((check) => (
                <li key={check.id}>
                  <span className={check.status === 'pass' ? 'text-emerald-300' : 'text-slate-500'}>
                    {check.status === 'pass' ? 'ผ่าน' : 'ไม่เกี่ยวข้อง'}
                  </span>{' '}
                  {RULE_TEXT[check.id]?.name ?? check.id}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
