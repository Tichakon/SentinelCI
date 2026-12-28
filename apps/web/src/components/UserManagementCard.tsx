'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { api, type ManagedUserRecord } from '@/lib/api';
import { ResetPasswordDialog } from './ResetPasswordDialog';

interface UserManagementCardProps {
  currentUserId: string;
  onNotice: (message: string) => void;
  /** Called after a deletion: the deleted user's credentials become ownerless. */
  onUserDeleted: () => void;
}

const INPUT_CLASS =
  'w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none';

export function UserManagementCard({
  currentUserId,
  onNotice,
  onUserDeleted,
}: UserManagementCardProps) {
  const [users, setUsers] = useState<ManagedUserRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [creating, setCreating] = useState(false);

  const [deletingUser, setDeletingUser] = useState<ManagedUserRecord | null>(null);
  const [resettingUser, setResettingUser] = useState<ManagedUserRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const loadUsers = useCallback(async () => {
    try {
      const res = await api.listUsers();
      setUsers(res.users);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'โหลดรายชื่อผู้ใช้ไม่สำเร็จ');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    setError(null);
    try {
      const res = await api.createUser(email.trim(), password);
      setEmail('');
      setPassword('');
      setShowPassword(false);
      onNotice(`เพิ่มผู้ใช้ ${res.user.email} แล้ว แจ้งให้ผู้ใช้เปลี่ยนรหัสผ่านหลังเข้าสู่ระบบครั้งแรก`);
      await loadUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'เพิ่มผู้ใช้ไม่สำเร็จ');
    } finally {
      setCreating(false);
    }
  }

  async function confirmDelete() {
    if (!deletingUser) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.deleteUser(deletingUser.id);
      onNotice(`ลบบัญชี ${deletingUser.email} แล้ว`);
      setDeletingUser(null);
      await loadUsers();
      onUserDeleted();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'ลบบัญชีไม่สำเร็จ');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <section
      aria-labelledby="user-management-title"
      className="space-y-4 rounded-lg border border-slate-800 bg-surface-900 p-4 sm:p-6"
    >
      <div>
        <h2
          id="user-management-title"
          className="text-sm font-semibold uppercase tracking-wider text-slate-300"
        >
          ผู้ใช้ในระบบ{!loading && ` (${users.length})`}
        </h2>
        <p className="mt-0.5 text-xs text-slate-400">
          บัญชีที่เพิ่มจากที่นี่เป็น Member และเห็นเฉพาะข้อมูลของตัวเอง
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-md border border-rose-500/40 bg-rose-950/40 p-3 text-xs text-rose-200"
        >
          {error}
        </div>
      )}

      <form onSubmit={handleCreate} className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="min-w-0 flex-1">
          <label htmlFor="new-user-email" className="mb-1 block text-xs font-medium text-slate-300">
            อีเมล
          </label>
          <input
            id="new-user-email"
            type="email"
            required
            maxLength={255}
            autoComplete="off"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="member@example.com"
            className={INPUT_CLASS}
          />
        </div>
        <div className="min-w-0 flex-1">
          <label
            htmlFor="new-user-password"
            className="mb-1 block text-xs font-medium text-slate-300"
          >
            รหัสผ่านแรก (อย่างน้อย 8 ตัวอักษร)
          </label>
          <div className="relative">
            <input
              id="new-user-password"
              type={showPassword ? 'text' : 'password'}
              required
              minLength={8}
              maxLength={128}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={`${INPUT_CLASS} pr-14`}
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              className="absolute inset-y-0 right-0 px-3 text-[11px] font-medium text-slate-400 hover:text-slate-200"
            >
              {showPassword ? 'ซ่อน' : 'แสดง'}
            </button>
          </div>
        </div>
        <button
          type="submit"
          disabled={creating}
          className="shrink-0 rounded-md bg-cyan-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
        >
          {creating ? 'กำลังเพิ่ม...' : 'เพิ่มผู้ใช้'}
        </button>
      </form>

      {loading ? (
        <div className="text-xs text-slate-400">กำลังโหลดรายชื่อผู้ใช้...</div>
      ) : (
        <ul className="divide-y divide-slate-800 rounded-md border border-slate-800 bg-surface-950/60">
          {users.map((u) => (
            <li
              key={u.id}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 text-xs"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="break-all font-medium text-white">{u.email}</span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      u.role === 'admin'
                        ? 'bg-cyan-500/15 text-cyan-300 ring-1 ring-cyan-500/40'
                        : 'bg-slate-800 text-slate-300'
                    }`}
                  >
                    {u.role}
                  </span>
                </div>
                <div className="mt-1 text-[11px] text-slate-400">
                  {u.projectCount} โปรเจกต์ · สร้างเมื่อ {new Date(u.createdAt).toLocaleDateString()}
                </div>
              </div>
              {u.id === currentUserId ? (
                <span className="shrink-0 text-[11px] text-slate-400">บัญชีของคุณ</span>
              ) : (
                <div className="flex shrink-0 gap-2">
                <button
                  type="button"
                  onClick={() => setResettingUser(u)}
                  aria-label={`รีเซ็ตรหัสผ่านของ ${u.email}`}
                  className="rounded border border-slate-700 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-surface-800"
                >
                  รีเซ็ตรหัสผ่าน
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDeleteError(null);
                    setDeletingUser(u);
                  }}
                  aria-label={`ลบบัญชี ${u.email}`}
                  className="shrink-0 rounded border border-rose-500/40 px-2.5 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-950/60"
                >
                  ลบ
                </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {resettingUser && (
        <ResetPasswordDialog
          user={resettingUser}
          onClose={() => setResettingUser(null)}
          onDone={() => {
            onNotice(`รีเซ็ตรหัสผ่านของ ${resettingUser.email} แล้ว ส่งรหัสใหม่ให้ผู้ใช้และแจ้งให้เปลี่ยนหลังเข้าสู่ระบบ`);
            setResettingUser(null);
          }}
        />
      )}

      {deletingUser && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-user-title"
        >
          <div className="w-full max-w-md space-y-4 rounded-xl border border-slate-700 bg-surface-900 p-5 shadow-2xl">
            <h3 id="delete-user-title" className="text-sm font-semibold text-white">
              ลบบัญชีนี้?
            </h3>
            <p className="break-all text-sm font-medium text-slate-200">{deletingUser.email}</p>
            <ul className="list-disc space-y-1 pl-5 text-xs text-slate-300">
              <li>ผู้ใช้จะออกจากระบบทันทีและเข้าใช้งานไม่ได้อีก</li>
              <li>
                โปรเจกต์จะยังอยู่ แต่กลุ่มโปรเจกต์ของผู้ใช้จะถูกลบและกู้คืนไม่ได้
                {deletingUser.soleOwnerCount > 0 &&
                  ` โปรเจกต์ ${deletingUser.soleOwnerCount} รายการจะไม่มีเจ้าของ ต้องให้ Admin ตั้งเจ้าของใหม่`}
              </li>
              <li>ประวัติสแกนยังอยู่กับโปรเจกต์ ส่วน Credential จะไม่มีเจ้าของและเห็นเฉพาะ Admin</li>
            </ul>
            {deleteError && (
              <div
                role="alert"
                className="rounded-md border border-rose-500/40 bg-rose-950/40 p-3 text-xs text-rose-200"
              >
                {deleteError}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                autoFocus
                disabled={deleting}
                onClick={() => setDeletingUser(null)}
                className="rounded-md border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-surface-800 disabled:opacity-50"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void confirmDelete()}
                className="rounded-md bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
              >
                {deleting ? 'กำลังลบ...' : 'ลบบัญชี'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
