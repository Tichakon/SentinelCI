'use client';

import Link from 'next/link';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  api,
  ApiError,
  type CredentialRecord,
  type ProjectRecord,
  type ScanSchedule,
  type ScheduleInput,
  type TemplateRecord,
} from '@/lib/api';
import { canScan } from '@/lib/project-roles';
import {
  describeTime,
  formatInZone,
  PAUSED_REASONS,
  timezoneOptions,
  WEEKDAYS,
} from '@/lib/schedule-format';

const FIELD =
  'w-full min-w-0 rounded-md border border-slate-700 bg-surface-950 px-3 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none disabled:opacity-50';

interface Props {
  project: ProjectRecord;
  credentials: CredentialRecord[];
  templates: TemplateRecord[];
}

export function ScanSchedulesCard({ project, credentials, templates }: Props) {
  const mayEdit = canScan(project.role);
  const [schedules, setSchedules] = useState<ScanSchedule[] | null>(null);
  const [defaultTimezone, setDefaultTimezone] = useState('Asia/Bangkok');
  /** Null: form closed; id null: a new schedule. */
  const [form, setForm] = useState<{ id: string | null; values: ScheduleInput } | null>(null);
  const [credentialLost, setCredentialLost] = useState(false);
  /** The template was deleted: the user has to choose, not get the repository's pipeline silently. */
  const [templateLost, setTemplateLost] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');

  const apply = useCallback((res: { schedules: ScanSchedule[]; defaultTimezone: string }) => {
    setSchedules(res.schedules);
    setDefaultTimezone(res.defaultTimezone);
  }, []);

  useEffect(() => {
    api
      .listSchedules(project.id)
      .then(apply)
      .catch(() => setError('โหลดตารางเวลาไม่สำเร็จ ลองรีเฟรชหน้านี้'));
  }, [project.id, apply]);

  const zones = useMemo(
    () => timezoneOptions(defaultTimezone, form?.values.timezone ?? ''),
    [defaultTimezone, form?.values.timezone],
  );
  const gitCredentials = credentials.filter((c) => c.type !== 'scanner_secret');

  async function run(action: () => Promise<void>, conflict = '') {
    setBusy(true);
    setError(null);
    setNotice('');
    try {
      await action();
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      setError(
        status === 409
          ? conflict
          : status === 400
            ? 'ข้อมูลไม่ถูกต้อง ตรวจ Branch เวลา Credential และ Template อีกครั้ง'
            : 'ทำรายการไม่สำเร็จ ลองใหม่อีกครั้ง',
      );
    } finally {
      setBusy(false);
    }
  }

  function openNew() {
    setTemplateLost(false);
    const usable = gitCredentials.some((c) => c.id === project.defaultCredentialId);
    setCredentialLost(Boolean(project.defaultCredentialId) && !usable);
    setForm({
      id: null,
      values: {
        branch: project.defaultBranch,
        templateId: project.defaultTemplateId,
        credentialId: usable ? project.defaultCredentialId : null,
        frequency: 'daily',
        weekday: 1,
        timeOfDay: '02:00',
        timezone: defaultTimezone,
      },
    });
  }

  function openEdit(s: ScanSchedule) {
    setTemplateLost(s.usesTemplate && !s.templateId);
    const usable = gitCredentials.some((c) => c.id === s.credentialId);
    setCredentialLost(s.usesCredential && !usable);
    setForm({
      id: s.id,
      values: {
        branch: s.branch,
        templateId: s.templateId,
        credentialId: usable ? s.credentialId : null,
        frequency: s.frequency,
        weekday: s.weekday ?? 1,
        timeOfDay: s.timeOfDay,
        timezone: s.timezone,
      },
    });
  }

  const set = (patch: Partial<ScheduleInput>) =>
    setForm((prev) => prev && { ...prev, values: { ...prev.values, ...patch } });

  function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    void run(async () => {
      apply(
        form.id
          ? await api.updateSchedule(project.id, form.id, form.values)
          : await api.createSchedule(project.id, form.values),
      );
      setForm(null);
      setNotice('บันทึกตารางเวลาแล้ว');
    }, 'โปรเจกต์นี้มีตารางเวลาครบจำนวนสูงสุดแล้ว');
  }

  function remove(s: ScanSchedule) {
    if (!window.confirm(`ลบตารางเวลา "${describeTime(s)}" ของ branch ${s.branch}? ผลสแกนเดิมยังอยู่`)) return;
    void run(async () => {
      await api.deleteSchedule(project.id, s.id);
      setSchedules((prev) => prev?.filter((x) => x.id !== s.id) ?? null);
      setNotice('ลบตารางเวลาแล้ว');
    });
  }

  return (
    <section aria-labelledby="schedules-title" className="rounded-xl border border-slate-800 bg-surface-900">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-5 py-4">
        <h2 id="schedules-title" className="text-sm font-semibold text-white">
          ตั้งเวลาสแกน
        </h2>
        <span aria-live="polite" className="min-w-0 flex-1 text-right text-xs text-emerald-300">
          {notice}
        </span>
        {mayEdit && !form && (
          <button
            type="button"
            onClick={openNew}
            className="rounded-md border border-slate-700 bg-surface-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-surface-700"
          >
            + เพิ่มเวลา
          </button>
        )}
      </div>

      {error && (
        <div role="alert" className="mx-5 mt-4 rounded-md border border-rose-500/40 bg-rose-950/40 p-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {form && (
        <form onSubmit={save} className="space-y-3 border-b border-slate-800 px-5 py-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="block min-w-0 text-xs text-slate-300">
              ความถี่
              <select
                value={form.values.frequency}
                onChange={(e) => set({ frequency: e.target.value as ScheduleInput['frequency'] })}
                className={`${FIELD} mt-1`}
              >
                <option value="daily">ทุกวัน</option>
                <option value="weekly">ทุกสัปดาห์</option>
              </select>
            </label>
            {form.values.frequency === 'weekly' && (
              <label className="block min-w-0 text-xs text-slate-300">
                วัน
                <select
                  value={form.values.weekday ?? 1}
                  onChange={(e) => set({ weekday: Number(e.target.value) })}
                  className={`${FIELD} mt-1`}
                >
                  {WEEKDAYS.map((day, i) => (
                    <option key={day} value={i}>
                      {day}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="block min-w-0 text-xs text-slate-300">
              เวลา
              <input
                type="time"
                required
                value={form.values.timeOfDay}
                onChange={(e) => set({ timeOfDay: e.target.value.slice(0, 5) })}
                className={`${FIELD} mt-1`}
              />
            </label>
            <label className="block min-w-0 text-xs text-slate-300">
              เขตเวลา
              <select
                value={form.values.timezone}
                onChange={(e) => set({ timezone: e.target.value })}
                className={`${FIELD} mt-1`}
              >
                {zones.map((z) => (
                  <option key={z} value={z}>
                    {z}
                  </option>
                ))}
              </select>
            </label>
            <label className="block min-w-0 text-xs text-slate-300">
              Branch
              <input
                required
                maxLength={120}
                value={form.values.branch}
                onChange={(e) => set({ branch: e.target.value })}
                className={`${FIELD} mt-1 font-mono`}
              />
            </label>
            <label className="block min-w-0 text-xs text-slate-300">
              Template
              <select
                required
                value={templateLost ? '' : (form.values.templateId ?? 'repo')}
                onChange={(e) => {
                  set({ templateId: e.target.value === 'repo' ? null : e.target.value });
                  setTemplateLost(false);
                }}
                className={`${FIELD} mt-1`}
              >
                {templateLost && (
                  <option value="" disabled>
                    Template เดิมถูกลบ เลือกใหม่
                  </option>
                )}
                <option value="repo">.gitlab-ci.yml ของ Repo</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block min-w-0 text-xs text-slate-300">
              Credential
              <select
                value={form.values.credentialId ?? ''}
                onChange={(e) => {
                  set({ credentialId: e.target.value || null });
                  setCredentialLost(false);
                }}
                className={`${FIELD} mt-1`}
              >
                <option value="">ไม่ใช้ (Public)</option>
                {gitCredentials.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {credentialLost && (
            <p className="text-xs text-amber-200">
              คุณใช้ Credential เดิมไม่ได้เพราะเป็นของสมาชิกคนอื่น เลือกของคุณเอง
              หรือเว้นไว้ถ้า Repository เป็น Public
            </p>
          )}
          <p className="text-xs text-slate-400">
            เมื่อบันทึก คุณจะเป็นผู้รับผิดชอบตารางนี้ สแกนจะใช้สิทธิ์และ Secret ของคุณ
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={busy}
              className="rounded-md bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
            >
              บันทึก
            </button>
            <button
              type="button"
              onClick={() => setForm(null)}
              className="rounded-md px-3 py-2 text-xs text-slate-300 hover:bg-surface-800"
            >
              ยกเลิก
            </button>
          </div>
        </form>
      )}

      {schedules === null ? (
        !error && <p className="px-5 py-4 text-xs text-slate-400">กำลังโหลด...</p>
      ) : schedules.length === 0 ? (
        !form && <p className="px-5 py-4 text-xs text-slate-400">ยังไม่ได้ตั้งเวลา สแกนจะเริ่มเมื่อมีคนสั่งเท่านั้น</p>
      ) : (
        <ul className="divide-y divide-slate-800">
          {schedules.map((s) => (
            <li key={s.id} className="flex flex-wrap items-start gap-x-4 gap-y-3 px-5 py-4">
              <div className="min-w-0 basis-full space-y-1 text-xs text-slate-400 sm:flex-1 sm:basis-0">
                <p className="text-sm font-medium text-white">{describeTime(s)}</p>
                <p className="[overflow-wrap:anywhere]">
                  <span className="font-mono text-slate-300">{s.branch}</span> ·{' '}
                  {s.templateName ?? (s.usesTemplate ? 'Template ถูกลบแล้ว' : '.gitlab-ci.yml ของ Repo')}
                </p>
                <p className="[overflow-wrap:anywhere]">
                  {s.nextRunAt
                    ? `ครั้งถัดไป ${formatInZone(s.nextRunAt, s.timezone)} (${s.timezone})`
                    : 'ปิดอยู่'}
                </p>
                <p className="[overflow-wrap:anywhere]">
                  ผู้รับผิดชอบ {s.responsibleEmail ?? 'ไม่มี'}
                  {s.lastScan && (
                    <>
                      {' · '}
                      <Link href={`/scans/${s.lastScan.id}`} className="text-cyan-400 hover:underline">
                        สแกนล่าสุด: {s.lastScan.status}
                      </Link>
                    </>
                  )}
                </p>
                {s.pausedReason && (
                  <p className="text-amber-200">
                    ระบบหยุดตารางนี้: {PAUSED_REASONS[s.pausedReason]}
                    {mayEdit && ' กดแก้ไขแล้วบันทึกเพื่อเริ่มใหม่'}
                  </p>
                )}
              </div>
              {mayEdit && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={s.enabled}
                    aria-label={`เปิดใช้ ${describeTime(s)} ${s.branch}`}
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        apply(await api.setScheduleEnabled(project.id, s.id, !s.enabled));
                        setNotice(s.enabled ? 'ปิดแล้ว' : 'เปิดแล้ว คุณเป็นผู้รับผิดชอบ');
                      }, 'เปิดไม่ได้ เพราะ Credential หรือ Template ของตารางนี้ใช้ไม่ได้ กดแก้ไขแล้วเลือกใหม่')
                    }
                    className={`relative mr-2 h-6 w-11 shrink-0 rounded-full disabled:opacity-50 ${s.enabled ? 'bg-cyan-600' : 'bg-slate-600'}`}
                  >
                    <span
                      className={`absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white transition-transform ${s.enabled ? 'translate-x-5' : ''}`}
                    />
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => openEdit(s)}
                    className="rounded-md px-3 py-2 text-xs text-slate-200 hover:bg-surface-800 disabled:opacity-50"
                  >
                    แก้ไข
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => remove(s)}
                    className="rounded-md px-3 py-2 text-xs text-rose-300 hover:bg-rose-950/40 disabled:opacity-50"
                  >
                    ลบ
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
