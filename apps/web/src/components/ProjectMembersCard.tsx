'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type ProjectMember, type ProjectRole } from '@/lib/api';
import { PROJECT_ROLES, roleLabel } from '@/lib/project-roles';

const LAST_OWNER = 'ต้องมีเจ้าของอย่างน้อยหนึ่งคน ตั้งเจ้าของคนอื่นก่อน';
const FIELD =
  'rounded-md border border-slate-700 bg-surface-950 px-3 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none disabled:opacity-50';

interface Props {
  projectId: string;
  /** Owners and admins. Everyone else sees the list and may leave. */
  canManage: boolean;
  /** The signed-in user's own role changed. */
  onOwnRoleChanged: () => void;
  onLeft: () => void;
}

export function ProjectMembersCard({ projectId, canManage, onOwnRoleChanged, onLeft }: Props) {
  const [members, setMembers] = useState<ProjectMember[] | null>(null);
  const [me, setMe] = useState<{ id: string; isAdmin: boolean } | null>(null);
  const [email, setEmail] = useState('');
  const [newRole, setNewRole] = useState<ProjectRole>('viewer');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    const [list, user] = await Promise.all([api.listProjectMembers(projectId), api.me()]);
    setMembers(list.members);
    setMe({ id: user.user.id, isAdmin: user.user.role === 'admin' });
  }, [projectId]);

  useEffect(() => {
    load().catch(() => setError('โหลดรายชื่อสมาชิกไม่สำเร็จ ลองรีเฟรชหน้านี้'));
  }, [load]);

  async function run(action: () => Promise<void>, messages: Record<number, string>) {
    setBusy(true);
    setError(null);
    setNotice('');
    try {
      await action();
    } catch (err) {
      const known = err instanceof ApiError ? messages[err.status] : undefined;
      setError(known ?? 'ทำรายการไม่สำเร็จ สิทธิ์ของคุณอาจเปลี่ยนไปแล้ว ลองรีเฟรชหน้านี้');
    } finally {
      setBusy(false);
    }
  }

  function add(e: React.FormEvent) {
    e.preventDefault();
    void run(
      async () => {
        await api.addProjectMember(projectId, email.trim(), newRole);
        setNotice(`เพิ่ม ${email.trim()} แล้ว`);
        setEmail('');
        await load();
      },
      {
        400: 'รูปแบบอีเมลไม่ถูกต้อง',
        404: 'ไม่พบบัญชีที่ใช้อีเมลนี้ ให้ Admin สร้างบัญชีก่อน',
        409: 'ผู้ใช้นี้เป็นสมาชิกอยู่แล้ว',
      },
    );
  }

  function changeRole(member: ProjectMember, role: ProjectRole) {
    const self = member.userId === me?.id;
    if (
      self &&
      !me?.isAdmin &&
      !window.confirm(`เปลี่ยนสิทธิ์ของคุณเป็น "${roleLabel(role)}"? คุณจะจัดการสมาชิกไม่ได้อีก`)
    ) {
      return;
    }
    void run(
      async () => {
        await api.setProjectMemberRole(projectId, member.userId, role);
        setNotice(`เปลี่ยน ${member.email} เป็น${roleLabel(role)}แล้ว`);
        await load();
        if (self) onOwnRoleChanged();
      },
      { 409: LAST_OWNER },
    );
  }

  function remove(member: ProjectMember) {
    const self = member.userId === me?.id;
    const question = self
      ? 'ออกจากโปรเจกต์นี้? คุณจะไม่เห็นผลสแกนของโปรเจกต์นี้อีก รวมถึงสแกนที่คุณเคยสั่ง'
      : `นำ ${member.email} ออกจากโปรเจกต์? ผู้ใช้จะไม่เห็นผลสแกนของโปรเจกต์นี้ทันที`;
    if (!window.confirm(question)) return;
    void run(
      async () => {
        await api.removeProjectMember(projectId, member.userId);
        if (self && !me?.isAdmin) {
          onLeft();
          return;
        }
        setNotice(`นำ ${member.email} ออกแล้ว`);
        await load();
        if (self) onOwnRoleChanged();
      },
      { 409: LAST_OWNER },
    );
  }

  return (
    <section
      aria-labelledby="project-members-title"
      className="rounded-xl border border-slate-800 bg-surface-900"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-5 py-4">
        <h2 id="project-members-title" className="text-sm font-semibold text-white">
          สมาชิก
          {members && <span className="ml-2 text-xs font-normal text-slate-400">{members.length} คน</span>}
        </h2>
        <span aria-live="polite" className="min-w-0 break-words text-xs text-emerald-300">
          {notice}
        </span>
      </div>

      {canManage && (
        <form onSubmit={add} className="space-y-2 border-b border-slate-800 px-5 py-4">
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="email"
              required
              aria-label="อีเมลของผู้ใช้ที่จะเพิ่ม"
              placeholder="อีเมลของผู้ใช้"
              autoComplete="off"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={`${FIELD} min-w-0 flex-1`}
            />
            <div className="flex gap-2">
              <select
                aria-label="บทบาทของสมาชิกใหม่"
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as ProjectRole)}
                className={`${FIELD} flex-1`}
              >
                {PROJECT_ROLES.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                disabled={busy}
                className="shrink-0 rounded-md bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
              >
                เพิ่ม
              </button>
            </div>
          </div>
          <p className="text-xs text-slate-400">
            {roleLabel(newRole)}: {PROJECT_ROLES.find((r) => r.value === newRole)?.hint}
          </p>
        </form>
      )}

      {error && (
        <div
          role="alert"
          className="mx-5 mt-4 rounded-md border border-rose-500/40 bg-rose-950/40 p-3 text-xs text-rose-200"
        >
          {error}
        </div>
      )}
      {members && !members.some((m) => m.role === 'owner') && (
        <p className="mx-5 mt-4 rounded-md border border-amber-500/40 bg-amber-950/30 p-3 text-xs text-amber-200">
          โปรเจกต์นี้ไม่มีเจ้าของ ให้ Admin เพิ่มหรือตั้งสมาชิกคนหนึ่งเป็นเจ้าของ
        </p>
      )}

      {members === null ? (
        !error && <p className="px-5 py-4 text-xs text-slate-400">กำลังโหลด...</p>
      ) : (
        <ul className="divide-y divide-slate-800">
          {members.map((m) => {
            const self = m.userId === me?.id;
            return (
              <li key={m.userId} className="flex flex-wrap items-center gap-2 px-5 py-3">
                <span className="min-w-0 basis-full break-all sm:flex-1 sm:basis-0 text-sm text-white">
                  {m.email}
                  {self && <span className="ml-1.5 text-xs text-slate-400">(คุณ)</span>}
                </span>
                <div className="flex items-center gap-2">
                {canManage ? (
                  <select
                    aria-label={`บทบาทของ ${m.email}`}
                    value={m.role}
                    disabled={busy}
                    onChange={(e) => changeRole(m, e.target.value as ProjectRole)}
                    className={FIELD}
                  >
                    {PROJECT_ROLES.map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="text-xs text-slate-300">{roleLabel(m.role)}</span>
                )}
                {(canManage || self) && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => remove(m)}
                    aria-label={self ? 'ออกจากโปรเจกต์' : `นำ ${m.email} ออก`}
                    className="rounded-md px-3 py-2 text-xs text-rose-300 hover:bg-rose-950/40 disabled:opacity-50"
                  >
                    {self ? 'ออก' : 'นำออก'}
                  </button>
                )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
