'use client';

import React from 'react';

/** Splits the textarea into one entry per non-empty line (the API validates and normalizes). */
export function parseIgnorePathsText(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function ignorePathsToText(paths: string[] | null | undefined): string {
  return (paths ?? []).join('\n');
}

interface IgnorePathsFieldProps {
  value: string;
  onChange: (next: string) => void;
  label?: string;
  id?: string;
}

export function IgnorePathsField({
  value,
  onChange,
  label = 'Ignore paths (ไม่บังคับ)',
  id = 'ignore-paths',
}: IgnorePathsFieldProps) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1.5 block text-xs font-medium text-slate-300">
        {label}
      </label>
      <textarea
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={3}
        spellCheck={false}
        placeholder={'หนึ่งบรรทัดต่อหนึ่ง path เช่น\nIPS/Layouts/UserManual/\n*.min.js'}
        className="w-full resize-y rounded-md border border-slate-700 bg-surface-950 px-3 py-2 font-mono text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
      />
      <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
        ไฟล์/โฟลเดอร์เหล่านี้จะ<strong>ไม่ถูกดึงลง workspace และไม่ถูกสแกน</strong> ใช้เมื่อ clone
        ล้มเพราะชื่อไฟล์ยาวเกิน 255 ไบต์ (ภาษาไทยนับ 3 ไบต์ต่ออักษร) หรืออยากข้ามไฟล์ที่ไม่ใช่โค้ดของทีม
        — path ที่มี <code>/</code> นับจาก root ของ repo
      </p>
    </div>
  );
}
