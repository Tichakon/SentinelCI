'use client';

import Link from 'next/link';
import React, { useEffect, useMemo, useState } from 'react';
import {
  api,
  type CredentialRecord,
  type DiscoveredGitRepo,
  type ProjectGroupColor,
  type ProjectGroupRecord,
  type TemplateRecord,
} from '@/lib/api';

interface GitImportModalProps {
  open: boolean;
  credentials: CredentialRecord[];
  templates: TemplateRecord[];
  groups: ProjectGroupRecord[];
  onClose: () => void;
  onImported: () => void;
}

export function GitImportModal({
  open,
  credentials,
  templates,
  groups,
  onClose,
  onImported,
}: GitImportModalProps) {
  const patCredentials = useMemo(
    () => credentials.filter((c) => c.type === 'git_pat'),
    [credentials],
  );

  const [provider, setProvider] = useState<'github' | 'gitlab'>('github');
  const [baseUrl, setBaseUrl] = useState('');
  const [credentialId, setCredentialId] = useState('');
  const [search, setSearch] = useState('');
  const [listFilter, setListFilter] = useState('');

  const [repos, setRepos] = useState<DiscoveredGitRepo[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [fetchedOnce, setFetchedOnce] = useState(false);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [groupMode, setGroupMode] = useState<'none' | 'existing' | 'new' | 'auto_namespace'>(
    'auto_namespace',
  );
  const [targetGroupId, setTargetGroupId] = useState('');
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupColor, setNewGroupColor] = useState<ProjectGroupColor>('cyan');
  const [defaultTemplateId, setDefaultTemplateId] = useState('');

  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSuccessMsg(null);
    if (!credentialId && patCredentials.length > 0) {
      setCredentialId(patCredentials[0].id);
    }
    if (!targetGroupId && groups.length > 0) {
      setTargetGroupId(groups[0].id);
    }
  }, [open, patCredentials, groups, credentialId, targetGroupId]);

  if (!open) return null;

  async function fetchRepos() {
    if (!credentialId) {
      setError('กรุณาเลือก Personal Access Token (git_pat) ก่อน');
      return;
    }
    setLoadingRepos(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await api.fetchGitProviderRepos({
        provider,
        baseUrl: baseUrl.trim() || null,
        credentialId,
        search: search.trim() || undefined,
        fetchAll: true,
      });
      setRepos(res.repos);
      setTruncated(Boolean(res.truncated));
      setListFilter('');
      setFetchedOnce(true);
      setSelectedIds(new Set());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ไม่สามารถดึงรายการ Repo ได้');
    } finally {
      setLoadingRepos(false);
    }
  }

  const normalizedFilter = listFilter.trim().toLowerCase();
  const filteredRepos = useMemo(() => {
    if (!normalizedFilter) return repos;
    return repos.filter(
      (r) =>
        r.fullName.toLowerCase().includes(normalizedFilter) ||
        r.name.toLowerCase().includes(normalizedFilter) ||
        r.namespace.toLowerCase().includes(normalizedFilter) ||
        (r.description ? r.description.toLowerCase().includes(normalizedFilter) : false),
    );
  }, [repos, normalizedFilter]);

  const selectableFilteredRepos = useMemo(
    () => filteredRepos.filter((r) => !r.alreadyImported),
    [filteredRepos],
  );

  const allFilteredSelected =
    selectableFilteredRepos.length > 0 &&
    selectableFilteredRepos.every((r) => selectedIds.has(r.id));

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAllFiltered() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        for (const r of selectableFilteredRepos) next.delete(r.id);
      } else {
        for (const r of selectableFilteredRepos) next.add(r.id);
      }
      return next;
    });
  }

  async function handleImport() {
    const chosen = repos.filter((r) => selectedIds.has(r.id));
    if (chosen.length === 0) {
      setError('กรุณาเลือกอย่างน้อย 1 Repository ที่ต้องการนำเข้า');
      return;
    }
    if (groupMode === 'existing' && !targetGroupId) {
      setError('กรุณาเลือก Project Group ปลายทาง');
      return;
    }
    if (groupMode === 'new' && !newGroupName.trim()) {
      setError('กรุณาระบุชื่อ Project Group ใหม่');
      return;
    }

    setImporting(true);
    setError(null);
    try {
      const res = await api.bulkImportProjects({
        repos: chosen.map((r) => ({
          name: r.name,
          repoUrl: r.cloneUrl,
          defaultBranch: r.defaultBranch,
          namespace: r.namespace,
        })),
        credentialId: credentialId || null,
        defaultTemplateId: defaultTemplateId || null,
        groupMode,
        groupId: groupMode === 'existing' ? targetGroupId : null,
        newGroupName: groupMode === 'new' ? newGroupName.trim() : undefined,
        newGroupColor,
      });

      const createdCount = res.created.length;
      const skippedCount = res.skipped.length;
      setSuccessMsg(
        `นำเข้าสำเร็จ ${createdCount} โปรเจกต์` +
          (skippedCount > 0 ? ` (ข้ามที่ซ้ำ/ไม่รองรับ ${skippedCount} รายการ)` : ''),
      );
      setSelectedIds(new Set());
      onImported();
      // Mark newly imported repos in current list
      const importedSet = new Set(chosen.map((c) => c.id));
      setRepos((prev) =>
        prev.map((r) => (importedSet.has(r.id) ? { ...r, alreadyImported: true } : r)),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ไม่สามารถนำเข้าโปรเจกต์ได้');
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col rounded-xl border border-slate-700 bg-surface-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-white">
              Import Repositories จาก Git Provider
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              ใช้ Personal Access Token (git_pat) ดึงรายการ Repo แล้วเลือกนำเข้าพร้อมจัดลง Group
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-2 py-1 text-xs text-slate-400 hover:bg-surface-800 hover:text-white"
          >
            ปิด
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto p-5">
          {error && (
            <div className="rounded-md border border-rose-500/40 bg-rose-950/30 p-3 text-xs text-rose-200">
              {error}
            </div>
          )}
          {successMsg && (
            <div className="rounded-md border border-emerald-500/40 bg-emerald-950/30 p-3 text-xs text-emerald-200">
              {successMsg}
            </div>
          )}

          {/* Step 1: Provider & PAT */}
          <div className="space-y-3 rounded-lg border border-slate-800 bg-surface-950/70 p-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Git Provider
                </label>
                <select
                  value={provider}
                  onChange={(e) => {
                    setProvider(e.target.value as 'github' | 'gitlab');
                    setRepos([]);
                    setFetchedOnce(false);
                  }}
                  className="w-full rounded-md border border-slate-700 bg-surface-900 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
                >
                  <option value="github">GitHub</option>
                  <option value="gitlab">GitLab / Self-Hosted GitLab</option>
                </select>
              </div>

              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Base URL (เว้นว่างสำหรับ {provider === 'github' ? 'github.com' : 'gitlab.com'})
                </label>
                <input
                  type="url"
                  placeholder={
                    provider === 'github'
                      ? 'https://api.github.com หรือ https://github.company.com'
                      : 'https://gitlab.com หรือ https://gitlab.company.com'
                  }
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  className="w-full rounded-md border border-slate-700 bg-surface-900 px-3 py-2 font-mono text-sm text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Personal Access Token (git_pat) <span className="text-rose-400">*</span>
                </label>
                {patCredentials.length === 0 ? (
                  <div className="rounded-md border border-amber-500/40 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
                    ยังไม่มี Credential ประเภท <code>git_pat</code> —{' '}
                    <Link href="/credentials" className="underline hover:text-white">
                      ไปเพิ่มที่หน้า Credentials Vault
                    </Link>
                  </div>
                ) : (
                  <select
                    value={credentialId}
                    onChange={(e) => setCredentialId(e.target.value)}
                    className="w-full rounded-md border border-slate-700 bg-surface-900 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
                  >
                    {patCredentials.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  คำค้นฝั่ง Git (ไม่บังคับ)
                </label>
                <input
                  type="search"
                  placeholder="ใช้กรณีมี >2,000 repo..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void fetchRepos();
                    }
                  }}
                  className="w-full rounded-md border border-slate-700 bg-surface-900 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                disabled={loadingRepos || patCredentials.length === 0}
                onClick={() => void fetchRepos()}
                className="rounded-md bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
              >
                {loadingRepos ? 'กำลังดึงรายการ Repo ทั้งหมด...' : 'ดึงรายการ Repo'}
              </button>
            </div>
          </div>

          {/* Step 2: Repo list */}
          {fetchedOnce && (
            <div className="space-y-2.5">
              {truncated && (
                <div className="rounded-md border border-amber-500/40 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
                  บัญชีนี้มี Repository มากกว่า 2,000 รายการ ระบบแสดงเฉพาะ 2,000 รายการล่าสุด —
                  สามารถใส่คำค้นฝั่ง Git ด้านบนแล้วกด &quot;ดึงรายการ Repo&quot; ใหม่เพื่อเจาะจงได้
                </div>
              )}

              {repos.length > 0 && (
                <div className="relative">
                  <input
                    type="search"
                    value={listFilter}
                    onChange={(e) => setListFilter(e.target.value)}
                    placeholder="กรองรายการ Repo ทันที (ชื่อ repo, org/namespace, คำอธิบาย)..."
                    aria-label="กรองรายการ Repo ทันที"
                    className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 pr-8 text-sm text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                  />
                  {listFilter && (
                    <button
                      type="button"
                      onClick={() => setListFilter('')}
                      aria-label="ล้างคำค้นหา"
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded px-1.5 py-0.5 text-xs text-slate-400 hover:bg-surface-800 hover:text-white"
                    >
                      ✕
                    </button>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs text-slate-300">
                  {normalizedFilter ? (
                    <>
                      แสดง <span className="font-semibold text-white">{filteredRepos.length}</span>{' '}
                      จาก <span className="font-semibold text-white">{repos.length}</span> รายการ
                    </>
                  ) : (
                    <>
                      พบ <span className="font-semibold text-white">{repos.length}</span> รายการ
                    </>
                  )}{' '}
                  (เลือกแล้ว <span className="font-semibold text-cyan-300">{selectedIds.size}</span>)
                </div>
                {selectableFilteredRepos.length > 0 && (
                  <button
                    type="button"
                    onClick={toggleSelectAllFiltered}
                    className="text-xs text-cyan-400 hover:text-cyan-300"
                  >
                    {allFilteredSelected
                      ? `ยกเลิกเลือกที่แสดง (${selectableFilteredRepos.length})`
                      : `เลือกทั้งหมดที่แสดง (${selectableFilteredRepos.length})`}
                  </button>
                )}
              </div>

              {filteredRepos.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-700 p-6 text-center text-xs text-slate-400">
                  {repos.length === 0
                    ? 'ไม่พบ Repository ที่ตรงกับเงื่อนไข'
                    : `ไม่พบ Repository ที่ตรงกับ "${listFilter.trim()}"`}
                </div>
              ) : (
                <div className="max-h-72 divide-y divide-slate-800 overflow-y-auto rounded-lg border border-slate-800 bg-surface-950/60">
                  {filteredRepos.map((repo) => {
                    const checked = selectedIds.has(repo.id);
                    return (
                      <label
                        key={repo.id}
                        className={`flex cursor-pointer items-start gap-3 px-3.5 py-2.5 text-xs transition ${
                          repo.alreadyImported
                            ? 'cursor-not-allowed opacity-60'
                            : 'hover:bg-surface-900'
                        }`}
                      >
                        <input
                          type="checkbox"
                          disabled={repo.alreadyImported}
                          checked={checked}
                          onChange={() => toggleSelect(repo.id)}
                          className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-600 bg-surface-900 text-cyan-500 focus:ring-cyan-500"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="break-all font-semibold text-white">
                              {repo.fullName}
                            </span>
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                              {repo.defaultBranch}
                            </span>
                            <span className="rounded bg-slate-800/80 px-1.5 py-0.5 text-[10px] capitalize text-slate-400">
                              {repo.visibility}
                            </span>
                            {repo.alreadyImported && (
                              <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                                Imported
                              </span>
                            )}
                          </div>
                          {repo.description && (
                            <p className="mt-0.5 truncate text-[11px] text-slate-400">
                              {repo.description}
                            </p>
                          )}
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Step 3: Target Group & Default Template */}
          {repos.length > 0 && (
            <div className="space-y-3 rounded-lg border border-slate-800 bg-surface-950/70 p-4">
              <div className="text-xs font-semibold text-slate-200">
                ตั้งค่าการจัดกลุ่ม &amp; ค่าเริ่มต้นสำหรับโปรเจกต์ที่เลือก
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs text-slate-400">การจัดลง Project Group</label>
                  <select
                    value={groupMode}
                    onChange={(e) =>
                      setGroupMode(
                        e.target.value as 'none' | 'existing' | 'new' | 'auto_namespace',
                      )
                    }
                    className="w-full rounded-md border border-slate-700 bg-surface-900 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
                  >
                    <option value="auto_namespace">
                      Auto-group ตาม Git Org / Namespace อัตโนมัติ
                    </option>
                    <option value="existing">ใส่ลง Group ที่มีอยู่แล้ว</option>
                    <option value="new">สร้าง Group ใหม่</option>
                    <option value="none">ไม่จัดกลุ่ม (Ungrouped)</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs text-slate-400">
                    Default Template (ไม่บังคับ)
                  </label>
                  <select
                    value={defaultTemplateId}
                    onChange={(e) => setDefaultTemplateId(e.target.value)}
                    className="w-full rounded-md border border-slate-700 bg-surface-900 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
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
              </div>

              {groupMode === 'existing' && (
                <div>
                  <label className="mb-1 block text-xs text-slate-400">เลือก Group ปลายทาง</label>
                  <select
                    value={targetGroupId}
                    onChange={(e) => setTargetGroupId(e.target.value)}
                    className="w-full rounded-md border border-slate-700 bg-surface-900 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
                  >
                    <option value="">-- เลือก Group --</option>
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {groupMode === 'new' && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs text-slate-400">ชื่อ Group ใหม่</label>
                    <input
                      type="text"
                      placeholder="เช่น Payment Services"
                      value={newGroupName}
                      onChange={(e) => setNewGroupName(e.target.value)}
                      className="w-full rounded-md border border-slate-700 bg-surface-900 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-slate-400">สีป้าย Group</label>
                    <select
                      value={newGroupColor}
                      onChange={(e) => setNewGroupColor(e.target.value as ProjectGroupColor)}
                      className="w-full rounded-md border border-slate-700 bg-surface-900 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
                    >
                      <option value="cyan">Cyan</option>
                      <option value="emerald">Emerald</option>
                      <option value="violet">Violet</option>
                      <option value="amber">Amber</option>
                      <option value="rose">Rose</option>
                      <option value="sky">Sky</option>
                      <option value="slate">Slate</option>
                    </select>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-800 px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-slate-700 bg-surface-800 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-surface-700"
          >
            ปิด
          </button>
          <button
            type="button"
            disabled={importing || selectedIds.size === 0}
            onClick={() => void handleImport()}
            className="rounded-md bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {importing ? 'กำลังนำเข้า...' : `นำเข้า ${selectedIds.size} โปรเจกต์`}
          </button>
        </div>
      </div>
    </div>
  );
}
