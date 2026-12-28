'use client';

import React, { useState } from 'react';
import { api, type ManagedUserRecord } from '@/lib/api';

interface Props {
  user: ManagedUserRecord;
  onClose: () => void;
  onDone: () => void;
}

export function ResetPasswordDialog({ user, onClose, onDone }: Props) {
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await api.resetUserPassword(user.id, password);
      onDone();
    } catch {
      setError('รีเซ็ตไม่สำเร็จ ผู้ใช้อาจถูกลบไปแล้ว ลองรีเฟรชหน้านี้');
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reset-password-title"
      onKeyDown={(e) => e.key === 'Escape' && !saving && onClose()}
    >
      <form
        onSubmit={submit}
        className="w-full max-w-md space-y-4 rounded-xl border border-slate-700 bg-surface-900 p-5 shadow-2xl"
      >
        <h3 id="reset-password-title" className="text-sm font-semibold text-white">
          รีเซ็ตรหัสผ่าน
        </h3>
        <p className="break-all text-sm font-medium text-slate-200">{user.email}</p>
        <p className="text-xs text-slate-300">
          ผู้ใช้จะออกจากระบบทุกเครื่องทันที โปรเจกต์ กลุ่ม และ Credential ยังอยู่ครบ
        </p>
        <div>
          <label htmlFor="reset-password" className="mb-1 block text-xs font-medium text-slate-300">
            รหัสผ่านใหม่ (อย่างน้อย 8 ตัวอักษร)
          </label>
          <div className="relative">
            <input
              id="reset-password"
              type={visible ? 'text' : 'password'}
              required
              autoFocus
              minLength={8}
              maxLength={128}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 pr-14 text-sm text-white focus:border-cyan-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setVisible((v) => !v)}
              className="absolute inset-y-0 right-0 px-3 text-[11px] font-medium text-slate-400 hover:text-slate-200"
            >
              {visible ? 'ซ่อน' : 'แสดง'}
            </button>
          </div>
        </div>
        {error && (
          <p role="alert" className="text-xs text-rose-300">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="rounded-md border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-surface-800 disabled:opacity-50"
          >
            ยกเลิก
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-md bg-cyan-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
          >
            {saving ? 'กำลังรีเซ็ต...' : 'รีเซ็ตรหัสผ่าน'}
          </button>
        </div>
      </form>
    </div>
  );
}
