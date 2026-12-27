'use client';

import React, { useEffect, useState } from 'react';
import { api, type CredentialRecord, type SecretShareMember } from '@/lib/api';

interface ShareSecretDialogProps {
  credential: CredentialRecord;
  onClose: () => void;
  onSaved: (sharedCount: number) => void;
}

export function ShareSecretDialog({ credential, onClose, onSaved }: ShareSecretDialogProps) {
  const [members, setMembers] = useState<SecretShareMember[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api
      .listSecretShares(credential.id)
      .then((res) => {
        if (!active) return;
        setMembers(res.members);
        setSelected(new Set(res.members.filter((m) => m.shared).map((m) => m.id)));
      })
      .catch(() => active && setError('โหลดรายชื่อสมาชิกไม่สำเร็จ'));
    return () => {
      active = false;
    };
  }, [credential.id]);

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  const removed = (members ?? []).filter((m) => m.shared && !selected.has(m.id)).length;

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await api.setSecretShares(credential.id, [...selected]);
      onSaved(selected.size);
    } catch {
      setError('บันทึกไม่สำเร็จ รายชื่อสมาชิกอาจเปลี่ยนไปแล้ว ปิดแล้วลองใหม่');
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-secret-title"
      onKeyDown={(e) => e.key === 'Escape' && !saving && onClose()}
    >
      <div className="w-full max-w-md space-y-4 rounded-xl border border-slate-700 bg-surface-900 p-5 shadow-2xl">
        <div>
          <h3 id="share-secret-title" className="text-sm font-semibold text-white">
            แชร์ให้สมาชิก
          </h3>
          <p className="mt-1 break-words text-xs text-slate-300">{credential.name}</p>
        </div>
        <p className="rounded-md border border-amber-500/40 bg-amber-950/30 p-3 text-xs text-amber-200">
          คนที่ได้รับแชร์อ่านค่าจริงได้ผ่านคำสั่งในสแกน แชร์เฉพาะคนที่ไว้ใจ
          และใช้ Token ที่มีสิทธิ์เท่าที่จำเป็น
        </p>
        {error && (
          <div
            role="alert"
            className="rounded-md border border-rose-500/40 bg-rose-950/40 p-3 text-xs text-rose-200"
          >
            {error}
          </div>
        )}
        {members === null ? (
          !error && <p className="text-xs text-slate-400">กำลังโหลด...</p>
        ) : members.length === 0 ? (
          <p className="text-xs text-slate-400">ยังไม่มีสมาชิกในระบบ</p>
        ) : (
          <ul className="max-h-64 divide-y divide-slate-800 overflow-y-auto rounded-md border border-slate-800">
            {members.map((m) => (
              <li key={m.id}>
                <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 text-xs text-slate-200 hover:bg-surface-800/60">
                  <input
                    type="checkbox"
                    checked={selected.has(m.id)}
                    disabled={saving}
                    onChange={() => toggle(m.id)}
                    className="h-4 w-4 shrink-0 rounded border-slate-600 bg-surface-950 text-cyan-500 focus:ring-cyan-500"
                  />
                  <span className="min-w-0 break-all">{m.email}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
        {removed > 0 && (
          <p className="text-xs text-amber-200">
            {removed} คนที่เลิกแชร์จะใช้ Secret นี้ในโปรเจกต์ไม่ได้อีก หากเคยอ่านค่าไปแล้วควรเปลี่ยน Token ด้วย
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            autoFocus
            disabled={saving}
            onClick={onClose}
            className="rounded-md border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-surface-800 disabled:opacity-50"
          >
            ยกเลิก
          </button>
          <button
            type="button"
            disabled={saving || !members?.length}
            onClick={() => void save()}
            className="rounded-md bg-cyan-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
          >
            {saving ? 'กำลังบันทึก...' : 'บันทึก'}
          </button>
        </div>
      </div>
    </div>
  );
}
