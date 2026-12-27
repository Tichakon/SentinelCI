'use client';

import React, { useMemo, useRef, useState } from 'react';
import {
  api,
  type CredentialRecord,
  type CredentialType,
} from '@/lib/api';
import { ShareSecretDialog } from './ShareSecretDialog';

interface CredentialVaultSectionProps {
  isAdmin: boolean;
  currentUserId: string;
  credentials: CredentialRecord[];
  onCredentialsChange: React.Dispatch<React.SetStateAction<CredentialRecord[]>>;
  onDeletedCredential?: (id: string) => void;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}

type ScannerPreset = 'defectdojo' | 'sonarqube' | 'custom_kv';

interface KvRow {
  key: string;
  value: string;
}

const TYPE_META: Record<
  CredentialType,
  { label: string; short: string; badgeClass: string }
> = {
  git_pat: {
    label: 'Git Personal Access Token',
    short: 'Git PAT',
    badgeClass: 'bg-cyan-500/15 text-cyan-300 ring-1 ring-cyan-500/30',
  },
  git_ssh: {
    label: 'Git SSH Private Key',
    short: 'Git SSH',
    badgeClass: 'bg-violet-500/15 text-violet-300 ring-1 ring-violet-500/30',
  },
  scanner_secret: {
    label: 'Scanner / API Secret',
    short: 'Scanner Secret',
    badgeClass: 'bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30',
  },
};

function getExpirationStatus(expiresAt?: string | null): {
  label: string;
  tone: 'expired' | 'soon' | 'ok';
} | null {
  if (!expiresAt) return null;
  const exp = new Date(expiresAt);
  if (Number.isNaN(exp.getTime())) return null;
  const diffDays = Math.ceil((exp.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
  if (diffDays < 0) {
    return { label: `หมดอายุแล้ว (${exp.toLocaleDateString()})`, tone: 'expired' };
  }
  if (diffDays <= 14) {
    return { label: `หมดอายุใน ${diffDays} วัน`, tone: 'soon' };
  }
  return { label: `หมดอายุ ${exp.toLocaleDateString()}`, tone: 'ok' };
}

export function CredentialVaultSection({
  credentials,
  isAdmin,
  currentUserId,
  onCredentialsChange,
  onDeletedCredential,
  onNotice,
  onError,
}: CredentialVaultSectionProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [editingCred, setEditingCred] = useState<CredentialRecord | null>(null);
  const [rotateSecret, setRotateSecret] = useState(false);

  // Common metadata fields
  const [name, setName] = useState('');
  const [type, setType] = useState<CredentialType>('git_pat');
  const [description, setDescription] = useState('');
  const [expiresAt, setExpiresAt] = useState('');

  // git_pat fields
  const [gitUsername, setGitUsername] = useState('');
  const [gitToken, setGitToken] = useState('');
  const [showToken, setShowToken] = useState(false);

  // git_ssh fields
  const [sshPrivateKey, setSshPrivateKey] = useState('');
  const [sshPassphrase, setSshPassphrase] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // scanner_secret fields
  const [scannerPreset, setScannerPreset] = useState<ScannerPreset>('defectdojo');
  const [dojoToken, setDojoToken] = useState('');
  const [sonarToken, setSonarToken] = useState('');
  const [sonarHostUrl, setSonarHostUrl] = useState('');
  const [kvRows, setKvRows] = useState<KvRow[]>([{ key: '', value: '' }]);

  // Test connection state
  const [testUrl, setTestUrl] = useState('');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  // Quick test from card
  const [cardTestingId, setCardTestingId] = useState<string | null>(null);
  const [cardTestResult, setCardTestResult] = useState<
    Record<string, { ok: boolean; message: string }>
  >({});

  const [sharingCred, setSharingCred] = useState<CredentialRecord | null>(null);
  const [claimingId, setClaimingId] = useState<string | null>(null);

  // Delete confirmation modal
  const [deletingCred, setDeletingCred] = useState<CredentialRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  const sshKeyHasValidPem = useMemo(() => {
    const trimmed = sshPrivateKey.trim();
    if (!trimmed) return null;
    return (
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(trimmed) &&
      /-----END [A-Z0-9 ]*PRIVATE KEY-----/.test(trimmed)
    );
  }, [sshPrivateKey]);

  function resetForm() {
    setName('');
    setType('git_pat');
    setDescription('');
    setExpiresAt('');
    setGitUsername('');
    setGitToken('');
    setShowToken(false);
    setSshPrivateKey('');
    setSshPassphrase('');
    setScannerPreset('defectdojo');
    setDojoToken('');
    setSonarToken('');
    setSonarHostUrl('');
    setKvRows([{ key: '', value: '' }]);
    setTestUrl('');
    setTestResult(null);
    setModalError(null);
    setRotateSecret(false);
  }

  function openCreateModal() {
    resetForm();
    setEditingCred(null);
    setModalOpen(true);
  }

  function openEditModal(cred: CredentialRecord) {
    resetForm();
    setEditingCred(cred);
    setName(cred.name);
    setType(cred.type);
    setDescription(cred.description ?? '');
    setExpiresAt(cred.expiresAt ? cred.expiresAt.slice(0, 10) : '');
    setRotateSecret(false);
    setModalOpen(true);
  }

  function buildPayload(): Record<string, unknown> | null {
    if (type === 'git_pat') {
      if (!gitToken.trim()) return null;
      return gitUsername.trim()
        ? { username: gitUsername.trim(), token: gitToken.trim() }
        : { token: gitToken.trim() };
    }
    if (type === 'git_ssh') {
      if (!sshPrivateKey.trim()) return null;
      return sshPassphrase.trim()
        ? { privateKey: sshPrivateKey, passphrase: sshPassphrase.trim() }
        : { privateKey: sshPrivateKey };
    }
    // scanner_secret
    if (scannerPreset === 'defectdojo') {
      if (!dojoToken.trim()) return null;
      return { apiToken: dojoToken.trim() };
    }
    if (scannerPreset === 'sonarqube') {
      if (!sonarToken.trim()) return null;
      const out: Record<string, string> = { SONAR_TOKEN: sonarToken.trim() };
      if (sonarHostUrl.trim()) out.SONAR_HOST_URL = sonarHostUrl.trim();
      return out;
    }
    const kv: Record<string, string> = {};
    for (const row of kvRows) {
      const k = row.key.trim();
      const v = row.value.trim();
      if (k && v) kv[k] = v;
    }
    return Object.keys(kv).length > 0 ? kv : null;
  }

  async function handleSshFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 64 * 1024) {
      setModalError('ไฟล์ SSH key มีขนาดใหญ่เกินไป (จำกัดไม่เกิน 64 KB)');
      return;
    }
    const text = await file.text();
    setSshPrivateKey(text);
    setModalError(null);
    e.target.value = '';
  }

  async function handleTestInModal() {
    setTesting(true);
    setTestResult(null);
    setModalError(null);
    try {
      const shouldUseExisting = Boolean(editingCred && !rotateSecret);
      if (shouldUseExisting && editingCred) {
        const res = await api.testCredential({
          credentialId: editingCred.id,
          testUrl: testUrl.trim() || undefined,
        });
        setTestResult(res);
      } else {
        const payload = buildPayload();
        if (!payload) {
          setModalError('กรุณากรอกข้อมูล Secret ให้ครบก่อนทดสอบ');
          return;
        }
        const res = await api.testCredential({
          type,
          payload,
          testUrl: testUrl.trim() || undefined,
        });
        setTestResult(res);
      }
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'ทดสอบไม่สำเร็จ',
      });
    } finally {
      setTesting(false);
    }
  }

  async function handleQuickTest(cred: CredentialRecord) {
    setCardTestingId(cred.id);
    try {
      const res = await api.testCredential({ credentialId: cred.id });
      setCardTestResult((prev) => ({ ...prev, [cred.id]: res }));
    } catch (err) {
      setCardTestResult((prev) => ({
        ...prev,
        [cred.id]: {
          ok: false,
          message: err instanceof Error ? err.message : 'ทดสอบไม่สำเร็จ',
        },
      }));
    } finally {
      setCardTestingId(null);
    }
  }

  async function handleSubmitModal(e: React.FormEvent) {
    e.preventDefault();
    setModalError(null);

    if (!name.trim()) {
      setModalError('กรุณาระบุชื่อ Credential');
      return;
    }

    const needsPayload = !editingCred || rotateSecret;
    let payload: Record<string, unknown> | undefined;
    if (needsPayload) {
      const built = buildPayload();
      if (!built) {
        setModalError('กรุณากรอกข้อมูล Secret ให้ครบถ้วน');
        return;
      }
      if (type === 'git_ssh' && sshKeyHasValidPem === false) {
        setModalError(
          'รูปแบบ SSH Private Key ไม่ถูกต้อง (ต้องมี -----BEGIN ... PRIVATE KEY----- และ -----END ... PRIVATE KEY-----)',
        );
        return;
      }
      payload = built;
    }

    setSaving(true);
    try {
      if (editingCred) {
        const res = await api.updateCredential(editingCred.id, {
          name: name.trim(),
          description: description.trim() || null,
          expiresAt: expiresAt || null,
          ...(payload ? { payload } : {}),
        });
        onCredentialsChange((prev) =>
          prev.map((c) => (c.id === editingCred.id ? res.credential : c)),
        );
        onNotice(
          rotateSecret
            ? `หมุนเวียน (Rotate) Secret ของ "${res.credential.name}" เรียบร้อยแล้ว`
            : `อัปเดตข้อมูล "${res.credential.name}" เรียบร้อยแล้ว`,
        );
      } else {
        const res = await api.createCredential({
          name: name.trim(),
          type,
          description: description.trim() || null,
          expiresAt: expiresAt || null,
          payload: payload!,
        });
        onCredentialsChange((prev) => [res.credential, ...prev]);
        onNotice(`บันทึก Credential "${res.credential.name}" แบบเข้ารหัสเรียบร้อยแล้ว`);
      }
      setModalOpen(false);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'บันทึกไม่สำเร็จ');
    } finally {
      setSaving(false);
    }
  }

  async function handleClaim(cred: CredentialRecord) {
    setClaimingId(cred.id);
    try {
      const res = await api.claimCredential(cred.id);
      onCredentialsChange((prev) =>
        prev.map((c) => (c.id === cred.id ? { ...c, createdBy: res.createdBy } : c)),
      );
      onNotice(`คุณเป็นเจ้าของ "${cred.name}" แล้ว`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'รับเป็นเจ้าของไม่สำเร็จ');
    } finally {
      setClaimingId(null);
    }
  }

  async function confirmDelete() {
    if (!deletingCred) return;
    setDeleting(true);
    try {
      await api.deleteCredential(deletingCred.id);
      onCredentialsChange((prev) => prev.filter((c) => c.id !== deletingCred.id));
      onDeletedCredential?.(deletingCred.id);
      onNotice(`ลบ Credential "${deletingCred.name}" เรียบร้อยแล้ว`);
      setDeletingCred(null);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'ลบ Credential ไม่สำเร็จ');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="rounded-lg border border-slate-800 bg-surface-900 p-4 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300">
            Credentials Vault
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            เข้ารหัสด้วย AES-256-GCM และไม่ส่งค่า Secret กลับในรูปแบบข้อความธรรมดา
          </p>
        </div>
        <button
          type="button"
          onClick={openCreateModal}
          className="shrink-0 rounded-md bg-cyan-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-cyan-500"
        >
          + Add Credential
        </button>
      </div>

      {credentials.length === 0 ? (
        <div className="rounded-md border border-dashed border-slate-800 bg-surface-950/50 p-6 text-center text-xs text-slate-400">
          ยังไม่มี Credential ในระบบ กดปุ่ม <strong className="text-slate-200">+ Add Credential</strong> เพื่อเพิ่ม Git PAT, SSH Key หรือ Scanner Secret
        </div>
      ) : (
        <div className="divide-y divide-slate-800 rounded-md border border-slate-800 bg-surface-950/60">
          {credentials.map((cred) => {
            const meta = TYPE_META[cred.type];
            const expStatus = getExpirationStatus(cred.expiresAt);
            const usageItems = cred.usage?.items ?? [];
            const usedIn = usageItems.filter((i) => i.kind !== 'share');
            const sharedWith = usageItems.filter((i) => i.kind === 'share');
            const canShare =
              isAdmin &&
              cred.type === 'scanner_secret' &&
              cred.createdBy === currentUserId &&
              !usageItems.some((i) => i.kind === 'defectdojo');
            const quickRes = cardTestResult[cred.id];

            return (
              <div
                key={cred.id}
                className="flex flex-col gap-3 px-4 py-3 text-xs sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-white break-words">
                      {cred.name}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-medium ${meta.badgeClass}`}
                    >
                      {meta.short}
                    </span>
                    {cred.createdBy === null && (
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300 ring-1 ring-amber-500/30">
                        ไม่มีเจ้าของ
                      </span>
                    )}
                    {usedIn.length > 0 && (
                      <span
                        title={usedIn.map((i) => i.label).join(', ')}
                        className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300 ring-1 ring-emerald-500/30"
                      >
                        ใช้ใน {usedIn.length} แห่ง
                      </span>
                    )}
                    {sharedWith.length > 0 && (
                      <span
                        title={sharedWith.map((i) => i.label).join(', ')}
                        className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-medium text-cyan-300 ring-1 ring-cyan-500/30"
                      >
                        แชร์ให้ {sharedWith.length} คน
                      </span>
                    )}
                    {expStatus && (
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                          expStatus.tone === 'expired'
                            ? 'bg-rose-500/15 text-rose-300 ring-1 ring-rose-500/30'
                            : expStatus.tone === 'soon'
                              ? 'bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30'
                              : 'bg-slate-800 text-slate-300'
                        }`}
                      >
                        {expStatus.label}
                      </span>
                    )}
                  </div>

                  {cred.description && (
                    <p className="text-[11px] text-slate-400 break-words">
                      {cred.description}
                    </p>
                  )}

                  {cred.createdBy === null && cred.type === 'scanner_secret' && (
                    <p className="text-[11px] text-amber-200/90">
                      ไม่ถูกส่งเข้าสแกนใด จนกว่าจะมีผู้รับเป็นเจ้าของ
                    </p>
                  )}

                  <div className="text-[11px] text-slate-500">
                    เพิ่มเมื่อ {new Date(cred.createdAt).toLocaleDateString()}
                    {cred.updatedAt && cred.updatedAt !== cred.createdAt && (
                      <> · อัปเดต {new Date(cred.updatedAt).toLocaleDateString()}</>
                    )}
                  </div>

                  {quickRes && (
                    <div
                      className={`mt-1 rounded px-2 py-1 text-[11px] ${
                        quickRes.ok
                          ? 'bg-emerald-950/50 text-emerald-300 border border-emerald-500/30'
                          : 'bg-rose-950/50 text-rose-300 border border-rose-500/30'
                      }`}
                    >
                      {quickRes.message}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {isAdmin && cred.createdBy === null && (
                    <button
                      type="button"
                      disabled={claimingId === cred.id}
                      onClick={() => void handleClaim(cred)}
                      className="rounded border border-amber-500/40 px-2.5 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-950/60 disabled:opacity-50"
                    >
                      {claimingId === cred.id ? 'กำลังบันทึก...' : 'รับเป็นเจ้าของ'}
                    </button>
                  )}
                  {canShare && (
                    <button
                      type="button"
                      onClick={() => setSharingCred(cred)}
                      aria-label={`แชร์ ${cred.name}`}
                      className="rounded border border-slate-700 bg-surface-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-surface-800"
                    >
                      แชร์
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={cardTestingId === cred.id}
                    onClick={() => void handleQuickTest(cred)}
                    className="rounded border border-slate-700 bg-surface-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-surface-800 disabled:opacity-50"
                  >
                    {cardTestingId === cred.id ? 'Testing...' : 'Test'}
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditModal(cred)}
                    className="rounded border border-cyan-500/40 bg-cyan-950/30 px-2.5 py-1 text-[11px] font-medium text-cyan-200 hover:bg-cyan-950/60"
                  >
                    แก้ไข / Rotate
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeletingCred(cred)}
                    className="rounded border border-rose-500/40 px-2.5 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-950/60"
                  >
                    ลบ
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Add / Edit & Rotate Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 sm:p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-label={editingCred ? 'Edit Credential' : 'Add Credential'}
        >
          <div className="my-auto w-full max-w-xl rounded-xl border border-slate-700 bg-surface-900 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
              <div>
                <h3 className="text-sm font-semibold text-white">
                  {editingCred ? 'แก้ไข / Rotate Credential' : 'เพิ่ม Credential ใหม่'}
                </h3>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  {editingCred
                    ? 'แก้ไขข้อมูลช่วยจำ หรือหมุนเวียน Secret ใหม่โดยไม่ทำให้การผูกใช้งานเดิมหลุด'
                    : 'เลือกประเภท Credential แล้วกรอกข้อมูลตามรูปแบบที่ระบบรองรับ'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                aria-label="Close modal"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSubmitModal} className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
              {modalError && (
                <div className="rounded-md border border-rose-500/40 bg-rose-950/40 p-3 text-xs text-rose-200">
                  {modalError}
                </div>
              )}

              {/* Type selector tabs */}
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  ประเภท Credential
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(['git_pat', 'git_ssh', 'scanner_secret'] as CredentialType[]).map(
                    (t) => {
                      const active = type === t;
                      return (
                        <button
                          key={t}
                          type="button"
                          disabled={Boolean(editingCred)}
                          onClick={() => {
                            setType(t);
                            setTestResult(null);
                            setModalError(null);
                          }}
                          className={`rounded-md border px-2.5 py-2 text-xs font-medium transition ${
                            active
                              ? 'border-cyan-500 bg-cyan-500/15 text-cyan-200'
                              : 'border-slate-700 bg-surface-950 text-slate-400 hover:text-slate-200'
                          } disabled:cursor-not-allowed disabled:opacity-60`}
                        >
                          {TYPE_META[t].short}
                        </button>
                      );
                    },
                  )}
                </div>
              </div>

              {/* Name & Expiration */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    ชื่อ Credential <span className="text-rose-400">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="เช่น GitLab Corporate PAT"
                    className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    วันหมดอายุ (ไม่บังคับ)
                  </label>
                  <input
                    type="date"
                    value={expiresAt}
                    onChange={(e) => setExpiresAt(e.target.value)}
                    className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none"
                  />
                </div>
              </div>

              {/* Description */}
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  หมายเหตุ (ไม่บังคับ)
                </label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="เช่น ใช้สำหรับดึง Template Repo ทีม Security"
                  className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                />
              </div>

              {/* Rotate toggle in Edit mode */}
              {editingCred && (
                <label className="flex cursor-pointer items-center gap-2 rounded-md border border-slate-800 bg-surface-950/70 px-3 py-2.5 text-xs text-slate-200">
                  <input
                    type="checkbox"
                    checked={rotateSecret}
                    onChange={(e) => setRotateSecret(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-600 bg-surface-950 text-cyan-500"
                  />
                  <span>หมุนเวียนค่า Secret ใหม่ (Rotate Secret)</span>
                </label>
              )}

              {/* Dynamic Secret Fields */}
              {(!editingCred || rotateSecret) && (
                <div className="space-y-3 rounded-lg border border-slate-800 bg-surface-950/60 p-3.5">
                  {type === 'git_pat' && (
                    <>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-slate-300">
                          Username (ไม่บังคับ — ค่าเริ่มต้น oauth2)
                        </label>
                        <input
                          type="text"
                          value={gitUsername}
                          onChange={(e) => setGitUsername(e.target.value)}
                          placeholder="oauth2 หรือชื่อผู้ใช้ Git"
                          className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 font-mono text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-slate-300">
                          Personal Access Token <span className="text-rose-400">*</span>
                        </label>
                        <div className="flex gap-2">
                          <input
                            type={showToken ? 'text' : 'password'}
                            required
                            value={gitToken}
                            onChange={(e) => setGitToken(e.target.value)}
                            placeholder="glpat-xxxx หรือ ghp_xxxx"
                            className="min-w-0 flex-1 rounded-md border border-slate-700 bg-surface-950 px-3 py-2 font-mono text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setShowToken((v) => !v)}
                            className="shrink-0 rounded-md border border-slate-700 bg-surface-900 px-3 py-2 text-xs text-slate-300 hover:bg-surface-800"
                          >
                            {showToken ? 'ซ่อน' : 'แสดง'}
                          </button>
                        </div>
                      </div>
                    </>
                  )}

                  {type === 'git_ssh' && (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="text-xs font-medium text-slate-300">
                          SSH Private Key (PEM / OpenSSH) <span className="text-rose-400">*</span>
                        </label>
                        <div>
                          <input
                            ref={fileInputRef}
                            type="file"
                            accept=".pem,.key,.txt,*"
                            onChange={(e) => void handleSshFileUpload(e)}
                            className="hidden"
                          />
                          <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            className="rounded border border-slate-700 bg-surface-900 px-2.5 py-1 text-[11px] font-medium text-cyan-300 hover:bg-surface-800"
                          >
                            อัปโหลดไฟล์ Key
                          </button>
                        </div>
                      </div>
                      <textarea
                        rows={6}
                        required
                        value={sshPrivateKey}
                        onChange={(e) => setSshPrivateKey(e.target.value)}
                        placeholder={
                          '-----BEGIN OPENSSH PRIVATE KEY-----\n...\n-----END OPENSSH PRIVATE KEY-----'
                        }
                        className="w-full rounded-md border border-slate-700 bg-surface-950 p-2.5 font-mono text-[11px] text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                      />
                      {sshKeyHasValidPem !== null && (
                        <p
                          className={`text-[11px] ${
                            sshKeyHasValidPem ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {sshKeyHasValidPem
                            ? '✓ ตรวจพบรูปแบบ PEM Private Key ถูกต้อง'
                            : '✕ ไม่พบหัว/ท้าย -----BEGIN ... PRIVATE KEY-----'}
                        </p>
                      )}
                      <div>
                        <label className="mb-1 block text-xs font-medium text-slate-300">
                          Passphrase (ไม่บังคับ)
                        </label>
                        <input
                          type="password"
                          value={sshPassphrase}
                          onChange={(e) => setSshPassphrase(e.target.value)}
                          placeholder="กรอกเฉพาะกรณี Key มีรหัสผ่าน"
                          className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 font-mono text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                        />
                      </div>
                    </>
                  )}

                  {type === 'scanner_secret' && (
                    <>
                      <div>
                        <label className="mb-1.5 block text-xs font-medium text-slate-300">
                          รูปแบบการกรอก
                        </label>
                        <div className="flex flex-wrap gap-2">
                          {(
                            [
                              ['defectdojo', 'DefectDojo API Token'],
                              ['sonarqube', 'SonarQube Token'],
                              ['custom_kv', 'Key–Value กำหนดเอง'],
                            ] as const
                          ).map(([id, label]) => (
                            <button
                              key={id}
                              type="button"
                              onClick={() => setScannerPreset(id)}
                              className={`rounded border px-2.5 py-1 text-[11px] font-medium ${
                                scannerPreset === id
                                  ? 'border-amber-500 bg-amber-500/15 text-amber-200'
                                  : 'border-slate-700 bg-surface-900 text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {scannerPreset === 'defectdojo' && (
                        <div>
                          <label className="mb-1 block text-xs font-medium text-slate-300">
                            DefectDojo API v2 Token <span className="text-rose-400">*</span>
                          </label>
                          <input
                            type="password"
                            required
                            value={dojoToken}
                            onChange={(e) => setDojoToken(e.target.value)}
                            placeholder="วาง DefectDojo API Token"
                            className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 font-mono text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                          />
                        </div>
                      )}

                      {scannerPreset === 'sonarqube' && (
                        <div className="space-y-2.5">
                          <div>
                            <label className="mb-1 block text-xs font-medium text-slate-300">
                              SONAR_TOKEN <span className="text-rose-400">*</span>
                            </label>
                            <input
                              type="password"
                              required
                              value={sonarToken}
                              onChange={(e) => setSonarToken(e.target.value)}
                              placeholder="squ_xxxx"
                              className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 font-mono text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-xs font-medium text-slate-300">
                              SONAR_HOST_URL (ไม่บังคับ)
                            </label>
                            <input
                              type="url"
                              value={sonarHostUrl}
                              onChange={(e) => setSonarHostUrl(e.target.value)}
                              placeholder="https://sonarqube.example.com"
                              className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 font-mono text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                            />
                          </div>
                        </div>
                      )}

                      {scannerPreset === 'custom_kv' && (
                        <div className="space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-medium text-slate-300">
                              ตัวแปร Key–Value (จะถูกฉีดเป็น Env ใน Job Container)
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setKvRows((prev) => [...prev, { key: '', value: '' }])
                              }
                              className="text-[11px] font-medium text-cyan-300 hover:text-cyan-200"
                            >
                              + เพิ่มแถว
                            </button>
                          </div>
                          {kvRows.map((row, idx) => (
                            <div key={idx} className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                              <input
                                type="text"
                                placeholder="ENV_KEY"
                                value={row.key}
                                onChange={(e) =>
                                  setKvRows((prev) =>
                                    prev.map((r, i) =>
                                      i === idx ? { ...r, key: e.target.value } : r,
                                    ),
                                  )
                                }
                                className="rounded-md border border-slate-700 bg-surface-950 px-2.5 py-1.5 font-mono text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none sm:col-span-5"
                              />
                              <input
                                type="password"
                                placeholder="Secret Value"
                                value={row.value}
                                onChange={(e) =>
                                  setKvRows((prev) =>
                                    prev.map((r, i) =>
                                      i === idx ? { ...r, value: e.target.value } : r,
                                    ),
                                  )
                                }
                                className="rounded-md border border-slate-700 bg-surface-950 px-2.5 py-1.5 font-mono text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none sm:col-span-6"
                              />
                              <button
                                type="button"
                                disabled={kvRows.length === 1}
                                onClick={() =>
                                  setKvRows((prev) => prev.filter((_, i) => i !== idx))
                                }
                                className="rounded border border-slate-700 px-2 py-1.5 text-xs text-slate-400 hover:text-rose-300 disabled:opacity-30 sm:col-span-1"
                                aria-label="Remove row"
                              >
                                ✕
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* Test Connection */}
              <div className="rounded-lg border border-slate-800 bg-surface-950/40 p-3 space-y-2">
                <div className="text-xs font-medium text-slate-300">
                  ทดสอบความถูกต้อง / การเชื่อมต่อ (ไม่บังคับ)
                </div>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    type="text"
                    value={testUrl}
                    onChange={(e) => setTestUrl(e.target.value)}
                    placeholder={
                      type === 'scanner_secret'
                        ? 'DefectDojo URL (เช่น https://defectdojo.internal)'
                        : 'Git Repository URL (เช่น https://github.com/org/repo.git)'
                    }
                    className="min-w-0 flex-1 rounded-md border border-slate-700 bg-surface-950 px-3 py-1.5 font-mono text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={testing}
                    onClick={() => void handleTestInModal()}
                    className="shrink-0 rounded-md border border-slate-700 bg-surface-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-surface-700 disabled:opacity-50"
                  >
                    {testing ? 'กำลังทดสอบ...' : 'ทดสอบ'}
                  </button>
                </div>
                {testResult && (
                  <div
                    className={`rounded px-2.5 py-1.5 text-[11px] ${
                      testResult.ok
                        ? 'border border-emerald-500/30 bg-emerald-950/50 text-emerald-300'
                        : 'border border-rose-500/30 bg-rose-950/50 text-rose-300'
                    }`}
                  >
                    {testResult.message}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap justify-end gap-2 border-t border-slate-800 pt-3">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-md border border-slate-700 bg-surface-800 px-4 py-2 text-xs font-medium text-slate-200 hover:bg-surface-700"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-md bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                >
                  {saving
                    ? 'กำลังบันทึก...'
                    : editingCred
                      ? rotateSecret
                        ? 'บันทึก & Rotate Secret'
                        : 'บันทึกการแก้ไข'
                      : 'บันทึก Credential'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Confirm Delete Modal */}
      {sharingCred && (
        <ShareSecretDialog
          credential={sharingCred}
          onClose={() => setSharingCred(null)}
          onSaved={(count) => {
            onNotice(
              count > 0
                ? `แชร์ "${sharingCred.name}" ให้สมาชิก ${count} คนแล้ว`
                : `เลิกแชร์ "${sharingCred.name}" แล้ว`,
            );
            setSharingCred(null);
            void api.listCredentials().then((res) => onCredentialsChange(res.credentials));
          }}
        />
      )}

      {deletingCred && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm delete credential"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-700 bg-surface-900 p-5 shadow-2xl space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-white">ยืนยันการลบ Credential</h3>
              <p className="mt-1 text-xs text-slate-300">
                ต้องการลบ <strong className="text-white">{deletingCred.name}</strong> ออกจาก Vault ใช่หรือไม่? การลบไม่สามารถย้อนกลับได้
              </p>
            </div>

            {deletingCred.usage && deletingCred.usage.count > 0 && (
              <div className="rounded-md border border-amber-500/40 bg-amber-950/30 p-3 text-xs text-amber-200 space-y-1">
                <div className="font-semibold">
                  คำเตือน: Credential นี้กำลังถูกใช้งานอยู่ใน {deletingCred.usage.count} แห่ง
                </div>
                <ul className="list-disc pl-4 text-[11px] text-amber-200/90">
                  {deletingCred.usage.items.map((item) => (
                    <li key={`${item.kind}-${item.id}`}>{item.label}</li>
                  ))}
                </ul>
                <p className="text-[11px] text-amber-300/80">
                  หากลบแล้ว การเชื่อมต่อของรายการด้านบนจะถูกปลดออกอัตโนมัติ (แนะนำให้ใช้ปุ่ม แก้ไข / Rotate แทนหากต้องการเปลี่ยน Token)
                </p>
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeletingCred(null)}
                className="rounded-md border border-slate-700 bg-surface-800 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-surface-700"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void confirmDelete()}
                className="rounded-md bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
              >
                {deleting ? 'กำลังลบ...' : 'ยืนยันการลบ'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
