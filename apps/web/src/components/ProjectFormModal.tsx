'use client';

import React, { useEffect, useState } from 'react';
import {
  api,
  type CredentialRecord,
  type ProjectGroupRecord,
  type ProjectRecord,
  type TemplateRecord,
} from '@/lib/api';
import { BranchPicker } from '@/components/BranchPicker';
import {
  IgnorePathsField,
  ignorePathsToText,
  parseIgnorePathsText,
} from '@/components/IgnorePathsField';

interface ProjectFormModalProps {
  open: boolean;
  editingProject: ProjectRecord | null;
  credentials: CredentialRecord[];
  templates: TemplateRecord[];
  groups?: ProjectGroupRecord[];
  onClose: () => void;
  onSaved: (project: ProjectRecord) => void;
}

export function ProjectFormModal({
  open,
  editingProject,
  credentials,
  templates,
  groups = [],
  onClose,
  onSaved,
}: ProjectFormModalProps) {
  const [name, setName] = useState('');
  const [repoUrl, setRepoUrl] = useState('');
  const [defaultBranch, setDefaultBranch] = useState('main');
  const [defaultTemplateId, setDefaultTemplateId] = useState('');
  const [defaultCredentialId, setDefaultCredentialId] = useState('');
  const [groupId, setGroupId] = useState('');
  const [ignorePathsText, setIgnorePathsText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (editingProject) {
      setName(editingProject.name);
      setRepoUrl(editingProject.repoUrl);
      setDefaultBranch(editingProject.defaultBranch || 'main');
      setDefaultTemplateId(editingProject.defaultTemplateId ?? '');
      setDefaultCredentialId(editingProject.defaultCredentialId ?? '');
      setGroupId(editingProject.groupId ?? '');
      setIgnorePathsText(ignorePathsToText(editingProject.ignorePaths));
    } else {
      setName('');
      setRepoUrl('');
      setDefaultBranch('main');
      setDefaultTemplateId('');
      setDefaultCredentialId('');
      setGroupId('');
      setIgnorePathsText('');
    }
  }, [open, editingProject]);

  if (!open) return null;

  // A new project belongs to its creator; an admin edits other people's projects as owner
  const role = editingProject?.role ?? 'owner';
  const groupOnly = role === 'viewer';
  const canGroup = editingProject?.isMember ?? true;
  const credentialUsable = credentials.some((c) => c.id === defaultCredentialId);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!repoUrl.trim()) {
      setError('กรุณาระบุ Git Repository URL');
      return;
    }

    setSubmitting(true);
    try {
      const group = canGroup ? { groupId: groupId || null } : {};
      const payload = {
        name: name.trim() || undefined,
        repoUrl: repoUrl.trim(),
        defaultBranch: defaultBranch.trim() || 'main',
        defaultTemplateId: defaultTemplateId || null,
        defaultCredentialId: defaultCredentialId || null,
        ...group,
        ignorePaths: parseIgnorePathsText(ignorePathsText),
      };

      const res = editingProject
        ? await api.updateProject(editingProject.id, groupOnly ? group : payload)
        : await api.createProject(payload);

      onSaved(res.project);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ไม่สามารถบันทึกโปรเจกต์ได้');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="flex max-h-[92vh] w-full max-w-lg flex-col rounded-xl border border-slate-700 bg-surface-900 shadow-2xl">
        <div className="flex shrink-0 items-center justify-between border-b border-slate-800 px-5 py-4">
          <h2 className="text-base font-semibold text-white">
            {groupOnly ? 'จัดกลุ่มโปรเจกต์' : editingProject ? 'แก้ไขโปรเจกต์' : 'สร้างโปรเจกต์ใหม่'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-2 py-1 text-xs text-slate-400 hover:bg-surface-800 hover:text-white"
          >
            ปิด
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="space-y-4 overflow-y-auto p-5">
          {error && (
            <div className="rounded-md border border-rose-500/40 bg-rose-950/30 p-3 text-xs text-rose-200">
              {error}
            </div>
          )}

          {!groupOnly && (
          <>
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              ชื่อโปรเจกต์ (ไม่บังคับ — ถ้าเว้นว่างจะดึงจากชื่อ Repo)
            </label>
            <input
              type="text"
              placeholder="เช่น my-backend-api"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              Git Repository URL <span className="text-rose-400">*</span>
            </label>
            <input
              type="text"
              required
              placeholder="https://github.com/org/repo.git"
              value={repoUrl}
              onChange={(e) => setRepoUrl(e.target.value)}
              readOnly={role !== 'owner'}
              className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 font-mono text-sm text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
            />
            <p className="mt-1 text-[11px] text-slate-400">
              {role === 'owner' ? (
                <>
                  ระบบจะ normalize URL อัตโนมัติ (เช่นตัด <code>.git</code> ท้าย URL) เพื่อไม่ให้ซ้ำซ้อน
                </>
              ) : (
                'เฉพาะเจ้าของโปรเจกต์เปลี่ยน URL ได้'
              )}
            </p>
          </div>
          </>
          )}

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              Project Group (เห็นเฉพาะคุณ)
            </label>
            <select
              value={groupId}
              onChange={(e) => setGroupId(e.target.value)}
              disabled={!canGroup}
              className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
            >
              <option value="">ไม่จัดกลุ่ม (Ungrouped)</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
            {!canGroup && (
              <p className="mt-1 text-[11px] text-slate-400">เพิ่มตัวเองเป็นสมาชิกก่อนจึงจะจัดกลุ่มได้</p>
            )}
          </div>

          {!groupOnly && (
          <>
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              Default Branch
            </label>
            <BranchPicker
              repoUrl={repoUrl}
              credentialId={credentialUsable ? defaultCredentialId : ''}
              value={defaultBranch}
              onChange={setDefaultBranch}
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                Default Template
              </label>
              <select
                value={defaultTemplateId}
                onChange={(e) => setDefaultTemplateId(e.target.value)}
                className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
              >
                <option value="">ใช้ .gitlab-ci.yml ของ Repo</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.folderPath ? `${t.folderPath}/` : ''}
                    {t.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                Default Credential
              </label>
              <select
                value={defaultCredentialId}
                onChange={(e) => setDefaultCredentialId(e.target.value)}
                className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
              >
                <option value="">Public repo (ไม่ใช้ Credential)</option>
                {defaultCredentialId && !credentialUsable && (
                  <option value={defaultCredentialId}>ของสมาชิกคนอื่น (คุณใช้สแกนไม่ได้)</option>
                )}
                {credentials
                  .filter((c) => c.type !== 'scanner_secret' || c.id === defaultCredentialId)
                  .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.type})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <IgnorePathsField
            id="project-ignore-paths"
            label="Ignore paths เริ่มต้น (ไม่บังคับ)"
            value={ignorePathsText}
            onChange={setIgnorePathsText}
          />
          </>
          )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-slate-800 px-5 py-3.5">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-slate-700 bg-surface-800 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-surface-700"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-md bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
            >
              {submitting ? 'กำลังบันทึก...' : editingProject ? 'บันทึกการแก้ไข' : 'สร้างโปรเจกต์'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
