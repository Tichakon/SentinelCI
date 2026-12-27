'use client';

import Link from 'next/link';
import React, { useEffect, useState } from 'react';
import { api, type ProjectScannerSecret } from '@/lib/api';
import { findDuplicateKeys } from '@/lib/scanner-secrets';

export function ProjectSecretsCard({ projectId }: { projectId: string }) {
  const [secrets, setSecrets] = useState<ProjectScannerSecret[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  function apply(next: ProjectScannerSecret[]) {
    setSecrets(next);
    setSelected(new Set(next.filter((s) => s.selected).map((s) => s.id)));
  }

  useEffect(() => {
    let active = true;
    api
      .listProjectSecrets(projectId)
      .then((res) => active && apply(res.secrets))
      .catch(() => active && setError('โหลดรายการ Secret ไม่สำเร็จ ลองรีเฟรชหน้านี้'));
    return () => {
      active = false;
    };
  }, [projectId]);

  function toggle(id: string) {
    setSaved(false);
    setError(null);
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  const duplicates = findDuplicateKeys((secrets ?? []).filter((s) => selected.has(s.id)));
  const changed = (secrets ?? []).some((s) => s.selected !== selected.has(s.id));

  async function save() {
    if (duplicates.length > 0) return;
    setSaving(true);
    setError(null);
    try {
      apply((await api.setProjectSecrets(projectId, [...selected])).secrets);
      setSaved(true);
    } catch {
      setError('บันทึกไม่สำเร็จ รายการอาจเปลี่ยนไปแล้ว ลองรีเฟรชหน้านี้');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      aria-labelledby="project-secrets-title"
      className="rounded-xl border border-slate-800 bg-surface-900"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-5 py-4">
        <div className="min-w-0">
          <h2 id="project-secrets-title" className="text-sm font-semibold text-white">
            Secret ที่ใช้ตอนสแกน
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            ใช้เฉพาะตอนที่คนสั่งสแกนมีสิทธิ์ใน Secret นั้น สมาชิกแต่ละคนเลือกของตัวเอง
          </p>
        </div>
        <div className="flex items-center gap-3">
          {changed && (
            <button
              type="button"
              disabled={saving || duplicates.length > 0}
              onClick={() => void save()}
              className="rounded-md bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
            >
              {saving ? 'กำลังบันทึก...' : 'บันทึก'}
            </button>
          )}
          <span aria-live="polite" className="text-xs text-emerald-300">
            {saved && !changed ? 'บันทึกแล้ว' : ''}
          </span>
        </div>
      </div>

      {(error || duplicates.length > 0) && (
        <div
          role="alert"
          className="mx-5 mt-4 rounded-md border border-rose-500/40 bg-rose-950/40 p-3 text-xs text-rose-200"
        >
          {error ??
            duplicates.map((d) => (
              <p key={d.key} className="break-words">
                <code>{d.key}</code> มีอยู่ทั้งใน {d.names.join(' และ ')} เลือกได้เพียงตัวเดียว
              </p>
            ))}
        </div>
      )}

      {secrets === null ? (
        !error && <p className="px-5 py-4 text-xs text-slate-400">กำลังโหลด...</p>
      ) : secrets.length === 0 ? (
        <p className="px-5 py-4 text-xs text-slate-400">
          ยังไม่มี Scanner Secret เพิ่มได้ที่{' '}
          <Link href="/settings" className="text-cyan-400 underline hover:text-cyan-300">
            Settings
          </Link>{' '}
          หรือขอให้ Admin แชร์ให้
        </p>
      ) : (
        <ul className="divide-y divide-slate-800">
          {secrets.map((s) => (
            <li key={s.id}>
              <label className="flex cursor-pointer items-start gap-3 px-5 py-3 hover:bg-surface-800/40">
                <input
                  type="checkbox"
                  checked={selected.has(s.id)}
                  disabled={saving}
                  onChange={() => toggle(s.id)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-600 bg-surface-950 text-cyan-500 focus:ring-cyan-500"
                />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 text-sm text-white">
                    <span className="break-words">{s.name}</span>
                    {s.shared && (
                      <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[11px] text-cyan-300 ring-1 ring-cyan-500/30">
                        แชร์จาก Admin
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 block break-words font-mono text-[11px] text-slate-400">
                    {s.keys.length > 0 ? s.keys.join(', ') : 'อ่านค่าไม่ได้ ต้องบันทึกใหม่ใน Settings'}
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
