'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  api,
  ApiError,
  type NotificationChannel,
  type NotificationChannelsResponse,
  type NotificationChannelType,
  type NotificationEventName,
} from '@/lib/api';

const FIELD =
  'w-full min-w-0 rounded-md border border-slate-700 bg-surface-950 px-3 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none disabled:opacity-50';

const TYPES: Record<NotificationChannelType, string> = {
  webhook: 'Webhook',
  teams: 'Microsoft Teams',
  email: 'อีเมล',
};
const EVENTS: Array<[NotificationEventName, string]> = [
  ['scan_failed', 'สแกนไม่สำเร็จ'],
  ['new_critical_high', 'พบ Critical หรือ High ใหม่'],
  ['scan_completed', 'สแกนจบทุกครั้ง'],
];

function describeError(code: string | null): string {
  if (!code) return 'ไม่ทราบสาเหตุ';
  const http = /^http_(\d+)$/.exec(code);
  if (http) return `ปลายทางตอบกลับรหัส ${http[1]}`;
  const smtp = /^smtp_(\d+)$/.exec(code);
  if (smtp) return `เซิร์ฟเวอร์อีเมลตอบกลับรหัส ${smtp[1]}`;
  const known: Record<string, string> = {
    timeout: 'ปลายทางไม่ตอบภายในเวลาที่กำหนด',
    connection_failed: 'เชื่อมต่อปลายทางไม่ได้',
    blocked_address: 'ปลายทางอยู่ในเครือข่ายที่ระบบไม่อนุญาต',
    address_unusable: 'ที่อยู่ปลายทางใช้ไม่ได้แล้ว กดแก้ไขแล้วใส่ใหม่',
    smtp_failed: 'เชื่อมต่อเซิร์ฟเวอร์อีเมลไม่ได้',
    email_disabled: 'ระบบยังไม่ได้ตั้งค่าอีเมล',
    no_recipients: 'ไม่มีผู้รับที่ระบบอนุญาต',
    channel_disabled: 'ช่องทางถูกปิด',
    some_recipients_rejected: 'ผู้รับบางรายถูกปฏิเสธ ตรวจที่อยู่อีเมล รายอื่นได้รับแล้ว',
  };
  return known[code] ?? 'เกิดข้อผิดพลาดภายในระบบ';
}

interface FormState {
  id: string | null;
  type: NotificationChannelType;
  name: string;
  target: string;
  events: NotificationEventName[];
  enabled: boolean;
}

export function NotificationChannelsCard({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const [data, setData] = useState<NotificationChannelsResponse | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => setData(await api.listNotificationChannels(projectId)), [projectId]);
  useEffect(() => {
    load().catch(() => setError('โหลดช่องทางแจ้งเตือนไม่สำเร็จ ลองรีเฟรชหน้านี้'));
  }, [load]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNotice('');
    try {
      await action();
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      setError(
        status === 429
          ? (err as ApiError).message
          : status === 409
            ? 'โปรเจกต์นี้มีช่องทางแจ้งเตือนครบจำนวนสูงสุดแล้ว'
            : status === 400
              ? form?.type === 'email'
                ? 'บันทึกไม่ได้ ตรวจรูปแบบอีเมล (ไม่เกิน 10 รายการ) และโดเมนที่ผู้ดูแลอนุญาต'
                : 'บันทึกไม่ได้ URL ต้องเป็น https และอยู่นอกเครือข่ายภายใน เว้นแต่ผู้ดูแลระบบอนุญาตไว้'
              : 'ทำรายการไม่สำเร็จ ลองใหม่อีกครั้ง',
      );
    } finally {
      setBusy(false);
    }
  }

  function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    const target = form.target.trim();
    const payload = {
      name: form.name.trim(),
      events: form.events,
      enabled: form.enabled,
      ...(target
        ? form.type === 'email'
          ? { recipients: target.split(/[\s,;]+/).filter(Boolean) }
          : { url: target }
        : {}),
    };
    void run(async () => {
      setData(
        form.id
          ? await api.updateNotificationChannel(projectId, form.id, payload)
          : await api.createNotificationChannel(projectId, { type: form.type, ...payload }),
      );
      setForm(null);
      setNotice('บันทึกแล้ว กดทดสอบเพื่อตรวจว่าข้อความไปถึง');
    });
  }

  function openEdit(c: NotificationChannel) {
    setForm({
      id: c.id,
      type: c.type,
      name: c.name,
      target: c.recipients?.join('\n') ?? '',
      events: c.events,
      enabled: c.enabled,
    });
  }

  function test(c: NotificationChannel) {
    void run(async () => {
      const res = await api.testNotificationChannel(projectId, c.id);
      setData(res);
      const last = res.channels.find((x) => x.id === c.id)?.lastDelivery;
      if (last?.status === 'sent') setNotice(`ส่งข้อความทดสอบไปที่ "${c.name}" แล้ว`);
      else setError(`ส่งข้อความทดสอบไม่สำเร็จ: ${describeError(last?.error ?? null)}`);
    });
  }

  function remove(c: NotificationChannel) {
    if (!window.confirm(`ลบช่องทาง "${c.name}"?`)) return;
    void run(async () => {
      await api.deleteNotificationChannel(projectId, c.id);
      await load();
      setNotice('ลบแล้ว');
    });
  }

  const smtpMissing = form?.type === 'email' && !data?.emailAvailable;
  const emailOff = smtpMissing && form?.id === null;

  return (
    <section aria-labelledby="notifications-title" className="rounded-xl border border-slate-800 bg-surface-900">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-5 py-4">
        <h2 id="notifications-title" className="text-sm font-semibold text-white">
          การแจ้งเตือน
        </h2>
        <span aria-live="polite" className="min-w-0 flex-1 text-right text-xs text-emerald-300 [overflow-wrap:anywhere]">
          {notice}
        </span>
        {canManage && data && !form && (
          <button
            type="button"
            onClick={() =>
              setForm({
                id: null,
                type: 'teams',
                name: '',
                target: '',
                events: ['scan_failed', 'new_critical_high'],
                enabled: true,
              })
            }
            className="rounded-md border border-slate-700 bg-surface-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-surface-700"
          >
            + เพิ่มช่องทาง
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
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block min-w-0 text-xs text-slate-300">
              ประเภท
              <select
                value={form.type}
                disabled={form.id !== null}
                onChange={(e) =>
                  setForm({ ...form, type: e.target.value as NotificationChannelType, target: '' })
                }
                className={`${FIELD} mt-1`}
              >
                {(Object.keys(TYPES) as NotificationChannelType[]).map((t) => (
                  <option key={t} value={t}>
                    {TYPES[t]}
                  </option>
                ))}
              </select>
            </label>
            <label className="block min-w-0 text-xs text-slate-300">
              ชื่อที่ใช้เรียก
              <input
                required
                maxLength={80}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className={`${FIELD} mt-1`}
              />
            </label>
          </div>
          {smtpMissing ? (
            <p className="text-xs text-amber-200">ระบบยังไม่ได้ตั้งค่าอีเมล ให้ผู้ดูแลเครื่องตั้งค่า SMTP ก่อน</p>
          ) : form.type === 'email' ? (
            <label className="block text-xs text-slate-300">
              อีเมลผู้รับ (บรรทัดละหนึ่งรายการ ไม่เกิน 10)
              <textarea
                required
                rows={3}
                value={form.target}
                onChange={(e) => setForm({ ...form, target: e.target.value })}
                className={`${FIELD} mt-1 font-mono`}
              />
            </label>
          ) : (
            <label className="block text-xs text-slate-300">
              URL ของ {TYPES[form.type]}
              {/* Shown as a password: the address itself lets anyone post to the channel */}
              <input
                type="password"
                autoComplete="off"
                required={form.id === null}
                placeholder={form.id ? 'เว้นว่างเพื่อใช้ URL เดิม' : 'https://'}
                value={form.target}
                onChange={(e) => setForm({ ...form, target: e.target.value })}
                className={`${FIELD} mt-1 font-mono`}
              />
              <span className="mt-1 block text-slate-400">
                ระบบเก็บแบบเข้ารหัส และจะไม่แสดง URL เต็มอีก
              </span>
            </label>
          )}
          <fieldset className="space-y-2">
            <legend className="mb-1 text-xs text-slate-300">แจ้งเมื่อ</legend>
            {EVENTS.map(([value, label]) => (
              <label key={value} className="flex items-center gap-2 text-xs text-slate-200">
                <input
                  type="checkbox"
                  checked={form.events.includes(value)}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      events: e.target.checked
                        ? [...form.events, value]
                        : form.events.filter((x) => x !== value),
                    })
                  }
                />
                {label}
              </label>
            ))}
          </fieldset>
          <label className="flex items-center gap-2 text-xs text-slate-200">
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
            />
            เปิดใช้ช่องทางนี้
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={busy || emailOff || form.events.length === 0}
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

      {data === null ? (
        !error && <p className="px-5 py-4 text-xs text-slate-400">กำลังโหลด...</p>
      ) : data.channels.length === 0 ? (
        !form && (
          <p className="px-5 py-4 text-xs text-slate-400">
            ยังไม่มีช่องทางแจ้งเตือน{!canManage && ' เจ้าของโปรเจกต์เป็นผู้เพิ่มได้'}
          </p>
        )
      ) : (
        <ul className="divide-y divide-slate-800">
          {data.channels.map((c) => (
            <li key={c.id} className="flex flex-wrap items-start gap-x-4 gap-y-3 px-5 py-4">
              <div className="min-w-0 basis-full space-y-1 text-xs text-slate-400 sm:flex-1 sm:basis-0">
                <p className="text-sm font-medium text-white [overflow-wrap:anywhere]">
                  {c.name}
                  {!c.enabled && <span className="ml-2 text-xs font-normal text-slate-400">(ปิดอยู่)</span>}
                </p>
                <p className="[overflow-wrap:anywhere]">
                  {TYPES[c.type]} · {c.type === 'email' ? `ผู้รับ ${c.recipientCount} ราย` : c.urlHost}
                </p>
                <p>แจ้งเมื่อ: {EVENTS.filter(([v]) => c.events.includes(v)).map(([, l]) => l).join(', ')}</p>
                {c.lastDelivery && (
                  <p className={c.lastDelivery.status === 'sent' ? 'text-emerald-300' : 'text-amber-200'}>
                    {c.lastDelivery.test ? 'ทดสอบ' : 'ส่ง'}ล่าสุด {new Date(c.lastDelivery.at).toLocaleString('th-TH')}:{' '}
                    {c.lastDelivery.status === 'sent'
                      ? 'สำเร็จ'
                      : c.lastDelivery.status === 'pending' && !c.lastDelivery.error
                        ? 'กำลังส่ง'
                        : `${c.lastDelivery.status === 'pending' ? 'ยังไม่สำเร็จ ระบบจะลองอีก' : 'ไม่สำเร็จ'} (${describeError(c.lastDelivery.error)})`}
                  </p>
                )}
              </div>
              {canManage && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => test(c)}
                    className="rounded-md border border-slate-700 px-3 py-2 text-xs text-slate-200 hover:bg-surface-800 disabled:opacity-50"
                  >
                    ทดสอบ
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => openEdit(c)}
                    className="rounded-md px-3 py-2 text-xs text-slate-200 hover:bg-surface-800 disabled:opacity-50"
                  >
                    แก้ไข
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => remove(c)}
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
