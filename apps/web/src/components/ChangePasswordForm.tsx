'use client';

import React, { useState } from 'react';
import { api, setAuthToken } from '@/lib/api';

interface ChangePasswordFormProps {
  onChanged: () => void;
  onCancel: () => void;
}

export function ChangePasswordForm({ onChanged, onCancel }: ChangePasswordFormProps) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      setError('รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await api.changePassword(currentPassword, newPassword);
      setAuthToken(res.token);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'เปลี่ยนรหัสผ่านไม่สำเร็จ');
    } finally {
      setSaving(false);
    }
  }

  const fields = [
    { id: 'current-password', label: 'รหัสผ่านปัจจุบัน', value: currentPassword, set: setCurrentPassword, min: 1, auto: 'current-password' },
    { id: 'new-password', label: 'รหัสผ่านใหม่ (อย่างน้อย 8 ตัวอักษร)', value: newPassword, set: setNewPassword, min: 8, auto: 'new-password' },
    { id: 'confirm-password', label: 'ยืนยันรหัสผ่านใหม่', value: confirmPassword, set: setConfirmPassword, min: 8, auto: 'new-password' },
  ];

  return (
    <form
      onSubmit={handleSubmit}
      className="mt-4 max-w-md space-y-3 border-t border-slate-800 pt-4"
    >
      {fields.map((f) => (
        <div key={f.id}>
          <label htmlFor={f.id} className="mb-1 block text-xs font-medium text-slate-300">
            {f.label}
          </label>
          <input
            id={f.id}
            type="password"
            required
            minLength={f.min}
            maxLength={128}
            autoComplete={f.auto}
            value={f.value}
            onChange={(e) => {
              f.set(e.target.value);
              setError(null);
            }}
            className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
          />
        </div>
      ))}
      <p className="text-[11px] text-slate-400">
        อุปกรณ์อื่นที่เข้าสู่ระบบค้างไว้จะต้องเข้าสู่ระบบใหม่
      </p>
      {error && (
        <p role="alert" className="text-xs text-rose-300">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={saving}
          className="rounded-md bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
        >
          {saving ? 'กำลังบันทึก...' : 'บันทึกรหัสผ่านใหม่'}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-md border border-slate-700 px-4 py-2 text-xs font-medium text-slate-200 hover:bg-surface-800"
        >
          ยกเลิก
        </button>
      </div>
    </form>
  );
}
