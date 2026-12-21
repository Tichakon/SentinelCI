'use client';

import Link from 'next/link';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  api,
  ApiError,
  type CredentialRecord,
  type TemplateRecord,
  type TemplateSourceRecord,
  type TemplateValidationResponse,
} from '@/lib/api';
import { YamlEditor } from '@/components/YamlEditor';

const NEW_TEMPLATE_STARTER = `stages:
  - security

trivy-fs:
  stage: security
  image: aquasec/trivy:latest
  script:
    - trivy fs --format json --output trivy-report.json .
  artifacts:
    paths:
      - trivy-report.json
`;

type SourceFilter = 'all' | 'custom' | 'git';

function buildCopyName(name: string): string {
  const dotIdx = name.lastIndexOf('.');
  if (dotIdx > 0) {
    return `${name.slice(0, dotIdx)}-copy${name.slice(dotIdx)}`;
  }
  return `${name}-copy.yml`;
}

export default function TemplatesPage() {
  const [sources, setSources] = useState<TemplateSourceRecord[]>([]);
  const [templates, setTemplates] = useState<TemplateRecord[]>([]);
  const [credentials, setCredentials] = useState<CredentialRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [unauthorized, setUnauthorized] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Git Sources collapsible panel
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [editingSourceId, setEditingSourceId] = useState<string | null>(null);
  const [sourceName, setSourceName] = useState('');
  const [sourceGitUrl, setSourceGitUrl] = useState('');
  const [sourceBranch, setSourceBranch] = useState('main');
  const [sourceCredId, setSourceCredId] = useState('');
  const [savingSource, setSavingSource] = useState(false);
  const [syncingSourceId, setSyncingSourceId] = useState<string | null>(null);

  // Delete modals
  const [deleteTemplateTarget, setDeleteTemplateTarget] = useState<TemplateRecord | null>(null);
  const [deletingTemplate, setDeletingTemplate] = useState(false);
  const [deleteSourceTarget, setDeleteSourceTarget] = useState<TemplateSourceRecord | null>(null);
  const [deleteSourceCascade, setDeleteSourceCascade] = useState(false);
  const [deletingSource, setDeletingSource] = useState(false);
  const [deleteModalError, setDeleteModalError] = useState<string | null>(null);

  // Sidebar search & filter
  const [searchQuery, setSearchQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});

  // Editor state
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [editorFolderPath, setEditorFolderPath] = useState('/custom');
  const [editorName, setEditorName] = useState('custom-security.yml');
  const [editorYaml, setEditorYaml] = useState(NEW_TEMPLATE_STARTER);
  const [baseline, setBaseline] = useState({
    folderPath: '/custom',
    name: 'custom-security.yml',
    yaml: NEW_TEMPLATE_STARTER,
  });
  const [liveValidation, setLiveValidation] = useState<TemplateValidationResponse | null>(null);
  const [savingTemplate, setSavingTemplate] = useState(false);

  const selectedTemplate = useMemo(
    () => templates.find((t) => t.id === selectedTemplateId) ?? null,
    [templates, selectedTemplateId],
  );

  const isDirty =
    editorFolderPath !== baseline.folderPath ||
    editorName !== baseline.name ||
    editorYaml !== baseline.yaml;

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    setUnauthorized(false);
    try {
      const [srcRes, tmplRes, credRes] = await Promise.all([
        api.listTemplateSources(),
        api.listTemplates(),
        api.listCredentials(),
      ]);
      setSources(srcRes.sources);
      setTemplates(tmplRes.templates);
      setCredentials(credRes.credentials);

      const initialExpanded: Record<string, boolean> = {};
      for (const t of tmplRes.templates) {
        initialExpanded[t.folderPath || '/'] = true;
      }
      setExpandedFolders((prev) => ({ ...initialExpanded, ...prev }));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setUnauthorized(true);
      } else {
        setError(err instanceof Error ? err.message : 'Failed to load templates');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const counts = useMemo(() => {
    let git = 0;
    let custom = 0;
    for (const t of templates) {
      if (t.sourceId) git += 1;
      else custom += 1;
    }
    return { all: templates.length, custom, git };
  }, [templates]);

  const filteredTemplates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return templates.filter((t) => {
      if (sourceFilter === 'custom' && t.sourceId !== null) return false;
      if (sourceFilter === 'git' && t.sourceId === null) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        (t.folderPath || '/').toLowerCase().includes(q)
      );
    });
  }, [templates, searchQuery, sourceFilter]);

  const folderTree = useMemo(() => {
    const map = new Map<string, TemplateRecord[]>();
    for (const tmpl of filteredTemplates) {
      const folder = tmpl.folderPath || '/';
      const list = map.get(folder) ?? [];
      list.push(tmpl);
      map.set(folder, list);
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([folder, items]) => ({
        folder,
        items: items.sort((a, b) => a.name.localeCompare(b.name)),
      }));
  }, [filteredTemplates]);

  function confirmDiscardIfDirty(): boolean {
    if (!isDirty) return true;
    return window.confirm('คุณมีการแก้ไขที่ยังไม่ได้บันทึก ต้องการละทิ้งการเปลี่ยนแปลงหรือไม่?');
  }

  function applyEditorState(folderPath: string, name: string, yaml: string) {
    setEditorFolderPath(folderPath);
    setEditorName(name);
    setEditorYaml(yaml);
    setBaseline({ folderPath, name, yaml });
  }

  function selectTemplate(tmpl: TemplateRecord) {
    if (tmpl.id === selectedTemplateId) return;
    if (!confirmDiscardIfDirty()) return;
    setSelectedTemplateId(tmpl.id);
    applyEditorState(tmpl.folderPath, tmpl.name, tmpl.yamlContent);
    setNotice(null);
  }

  function startNewCustomTemplate() {
    if (!confirmDiscardIfDirty()) return;
    setSelectedTemplateId(null);
    applyEditorState('/custom', 'new-scanner.yml', NEW_TEMPLATE_STARTER);
    setNotice(null);
  }

  function startDuplicateOrFork(tmpl: TemplateRecord) {
    if (!confirmDiscardIfDirty()) return;
    setSelectedTemplateId(null);
    const nextFolder = tmpl.sourceId ? '/custom' : tmpl.folderPath || '/custom';
    const nextName = buildCopyName(tmpl.name);
    setEditorFolderPath(nextFolder);
    setEditorName(nextName);
    setEditorYaml(tmpl.yamlContent);
    setBaseline({ folderPath: '', name: '', yaml: '' });
    setNotice(
      tmpl.sourceId
        ? `สร้างร่าง Custom Template จาก "${tmpl.name}" แล้ว กด Save Custom Template เพื่อบันทึก`
        : `คัดลอกร่างจาก "${tmpl.name}" แล้ว กด Save Custom Template เพื่อบันทึก`,
    );
  }

  function resetSourceForm() {
    setEditingSourceId(null);
    setSourceName('');
    setSourceGitUrl('');
    setSourceBranch('main');
    setSourceCredId('');
  }

  function startEditSource(src: TemplateSourceRecord) {
    setSourcesOpen(true);
    setEditingSourceId(src.id);
    setSourceName(src.name);
    setSourceGitUrl(src.gitUrl);
    setSourceBranch(src.branch);
    setSourceCredId(src.credentialId ?? '');
    setError(null);
    setNotice(null);
  }

  async function handleSaveSource(e: React.FormEvent) {
    e.preventDefault();
    setSavingSource(true);
    setError(null);
    setNotice(null);
    try {
      if (editingSourceId) {
        const res = await api.updateTemplateSource(editingSourceId, {
          name: sourceName.trim(),
          gitUrl: sourceGitUrl.trim(),
          branch: sourceBranch.trim() || 'main',
          credentialId: sourceCredId || null,
        });
        setSources((prev) =>
          prev.map((s) => (s.id === res.source.id ? res.source : s)),
        );
        resetSourceForm();
        setNotice(`อัปเดต Git Source "${res.source.name}" เรียบร้อยแล้ว`);
      } else {
        const res = await api.createTemplateSource({
          name: sourceName.trim(),
          gitUrl: sourceGitUrl.trim(),
          branch: sourceBranch.trim() || 'main',
          credentialId: sourceCredId || null,
        });
        setSources((prev) => [res.source, ...prev]);
        resetSourceForm();
        setNotice(
          `เพิ่ม Git Source "${res.source.name}" แล้ว กด "Sync Now" เพื่อดึงไฟล์ YAML`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save template source');
    } finally {
      setSavingSource(false);
    }
  }

  async function handleSyncSource(sourceId: string) {
    setSyncingSourceId(sourceId);
    setError(null);
    setNotice(null);
    try {
      const res = await api.syncTemplateSource(sourceId);
      setNotice(`ซิงก์สำเร็จ ${res.syncedCount} template จาก "${res.source.name}"`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to sync template source');
    } finally {
      setSyncingSourceId(null);
    }
  }

  async function handleConfirmDeleteSource() {
    if (!deleteSourceTarget) return;
    setDeletingSource(true);
    setDeleteModalError(null);
    setError(null);
    setNotice(null);
    try {
      const res = await api.deleteTemplateSource(deleteSourceTarget.id, {
        deleteTemplates: deleteSourceCascade,
      });
      const removedName = deleteSourceTarget.name;
      if (editingSourceId === deleteSourceTarget.id) {
        resetSourceForm();
      }
      if (
        deleteSourceCascade &&
        selectedTemplate &&
        selectedTemplate.sourceId === deleteSourceTarget.id
      ) {
        setSelectedTemplateId(null);
        applyEditorState('/custom', 'custom-security.yml', NEW_TEMPLATE_STARTER);
      }
      setDeleteSourceTarget(null);
      setDeleteSourceCascade(false);
      setDeleteModalError(null);
      await loadAll();
      setNotice(
        deleteSourceCascade
          ? `ลบ Git Source "${removedName}" และ template ที่ซิงก์มา ${res.deletedTemplatesCount} รายการแล้ว`
          : `ลบ Git Source "${removedName}" แล้ว (เก็บ template เดิมไว้เป็น Custom Template)`,
      );
    } catch (err) {
      setDeleteModalError(
        err instanceof Error ? err.message : 'Failed to delete template source',
      );
    } finally {
      setDeletingSource(false);
    }
  }

  async function handleSaveTemplate(e: React.FormEvent) {
    e.preventDefault();
    setSavingTemplate(true);
    setError(null);
    setNotice(null);
    try {
      const folder = editorFolderPath.trim() || '/';
      const name = editorName.trim();
      if (selectedTemplateId) {
        const res = await api.updateTemplate(selectedTemplateId, {
          folderPath: folder,
          name,
          yamlContent: editorYaml,
        });
        setTemplates((prev) =>
          prev.map((t) => (t.id === res.template.id ? res.template : t)),
        );
        applyEditorState(res.template.folderPath, res.template.name, res.template.yamlContent);
        setNotice(`อัปเดต Template "${res.template.name}" เรียบร้อยแล้ว`);
      } else {
        const res = await api.createTemplate({
          folderPath: folder,
          name,
          yamlContent: editorYaml,
        });
        setTemplates((prev) => [res.template, ...prev]);
        setSelectedTemplateId(res.template.id);
        setExpandedFolders((prev) => ({ ...prev, [res.template.folderPath]: true }));
        applyEditorState(res.template.folderPath, res.template.name, res.template.yamlContent);
        setNotice(`บันทึก Custom Template "${res.template.name}" เรียบร้อยแล้ว`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save template');
    } finally {
      setSavingTemplate(false);
    }
  }

  async function handleConfirmDeleteTemplate() {
    if (!deleteTemplateTarget) return;
    setDeletingTemplate(true);
    setDeleteModalError(null);
    setError(null);
    setNotice(null);
    try {
      await api.deleteTemplate(deleteTemplateTarget.id);
      const removedId = deleteTemplateTarget.id;
      const removedName = deleteTemplateTarget.name;
      setTemplates((prev) => prev.filter((t) => t.id !== removedId));
      if (selectedTemplateId === removedId) {
        setSelectedTemplateId(null);
        applyEditorState('/custom', 'custom-security.yml', NEW_TEMPLATE_STARTER);
      }
      setDeleteTemplateTarget(null);
      setDeleteModalError(null);
      setNotice(`ลบ Template "${removedName}" เรียบร้อยแล้ว`);
    } catch (err) {
      setDeleteModalError(err instanceof Error ? err.message : 'Failed to delete template');
    } finally {
      setDeletingTemplate(false);
    }
  }

  const deleteSourceTemplateCount = useMemo(() => {
    if (!deleteSourceTarget) return 0;
    return templates.filter((t) => t.sourceId === deleteSourceTarget.id).length;
  }, [deleteSourceTarget, templates]);

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      {/* Header Bar */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-white">Templates Manager</h1>
          <p className="mt-1 text-sm text-slate-400">
            จัดการ Pipeline Template สำหรับสแกน ซิงก์จาก Git Repository หรือเขียน Custom YAML พร้อมตรวจ Policy แบบเรียลไทม์
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSourcesOpen((v) => !v)}
            className={`inline-flex items-center gap-2 rounded-md border px-3 py-2 text-xs font-semibold transition-colors ${
              sourcesOpen
                ? 'border-cyan-500/60 bg-cyan-950/50 text-cyan-200'
                : 'border-slate-700 bg-surface-900 text-slate-200 hover:border-slate-600 hover:bg-surface-800'
            }`}
          >
            <span>Git Sources</span>
            <span className="rounded-full bg-slate-800 px-1.5 py-0.5 text-[10px] text-cyan-300">
              {sources.length}
            </span>
            <span className="text-[10px] text-slate-400">{sourcesOpen ? '▴' : '▾'}</span>
          </button>
          <button
            type="button"
            onClick={startNewCustomTemplate}
            className="rounded-md bg-cyan-600 px-3 py-2 text-xs font-semibold text-white hover:bg-cyan-500"
          >
            + New Template
          </button>
        </div>
      </div>

      {unauthorized && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 p-4 text-sm text-amber-200">
          Please{' '}
          <Link href="/settings" className="font-semibold underline">
            sign in via Settings
          </Link>{' '}
          to manage templates.
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 p-4 text-sm text-rose-200">
          {error}
        </div>
      )}

      {notice && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/30 p-4 text-sm text-emerald-200">
          {notice}
        </div>
      )}

      {/* Collapsible Git Template Sources Panel */}
      {sourcesOpen && (
        <div className="rounded-lg border border-slate-800 bg-surface-900 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300">
              {editingSourceId ? 'Edit Git Template Source' : 'Git Template Sources'}
            </h2>
            {editingSourceId && (
              <button
                type="button"
                onClick={resetSourceForm}
                className="text-xs text-slate-400 hover:text-white"
              >
                ยกเลิกการแก้ไข
              </button>
            )}
          </div>

          <form
            onSubmit={handleSaveSource}
            className="grid grid-cols-1 gap-3 md:grid-cols-12"
          >
            <input
              type="text"
              required
              placeholder="Source Name (e.g. Corp Security CI)"
              value={sourceName}
              onChange={(e) => setSourceName(e.target.value)}
              className="rounded-md border border-slate-700 bg-surface-950 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none md:col-span-3"
            />
            <input
              type="url"
              required
              placeholder="https://gitlab.example.com/sec/templates.git"
              value={sourceGitUrl}
              onChange={(e) => setSourceGitUrl(e.target.value)}
              className="rounded-md border border-slate-700 bg-surface-950 px-3 py-2 font-mono text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none md:col-span-4"
            />
            <input
              type="text"
              required
              placeholder="Branch"
              value={sourceBranch}
              onChange={(e) => setSourceBranch(e.target.value)}
              className="rounded-md border border-slate-700 bg-surface-950 px-3 py-2 font-mono text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none md:col-span-1"
            />
            <select
              value={sourceCredId}
              onChange={(e) => setSourceCredId(e.target.value)}
              className="rounded-md border border-slate-700 bg-surface-950 px-3 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none md:col-span-2"
            >
              <option value="">No credential</option>
              {credentials.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.type})
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={savingSource || unauthorized}
              className="rounded-md bg-cyan-600 px-3 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50 md:col-span-2"
            >
              {savingSource
                ? 'Saving...'
                : editingSourceId
                  ? 'Save Source'
                  : 'Register Source'}
            </button>
          </form>

          {sources.length === 0 ? (
            <div className="rounded-md border border-dashed border-slate-800 px-4 py-4 text-center text-xs text-slate-500">
              ยังไม่มี Git Template Source — เพิ่มด้านบนเพื่อซิงก์ไฟล์ `.yml` จาก Repository
            </div>
          ) : (
            <div className="divide-y divide-slate-800 rounded-md border border-slate-800 bg-surface-950/60">
              {sources.map((src) => (
                <div
                  key={src.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-white">{src.name}</div>
                    <div className="mt-0.5 truncate font-mono text-slate-400">
                      {src.gitUrl} <span className="text-cyan-400">({src.branch})</span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500">
                      Last Synced:{' '}
                      {src.lastSyncedAt ? new Date(src.lastSyncedAt).toLocaleString() : 'Never'}
                      {src.lastCommitSha ? ` • SHA ${src.lastCommitSha.slice(0, 10)}` : ''}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleSyncSource(src.id)}
                      disabled={syncingSourceId === src.id}
                      className="rounded-md border border-cyan-500/40 bg-cyan-950/40 px-2.5 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-900/50 disabled:opacity-50"
                    >
                      {syncingSourceId === src.id ? 'Syncing...' : 'Sync Now'}
                    </button>
                    <button
                      type="button"
                      onClick={() => startEditSource(src)}
                      className="rounded-md border border-slate-700 bg-surface-900 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-surface-800 hover:text-white"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteSourceTarget(src);
                        setDeleteSourceCascade(false);
                      }}
                      className="rounded-md border border-rose-500/40 bg-rose-950/30 px-2.5 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-950/60"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Main Workspace: Sidebar Tree + Editor */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Sidebar: Search + Filter + Folder Tree */}
        <div className="rounded-lg border border-slate-800 bg-surface-900 p-4 space-y-3 lg:col-span-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-white">Templates</h2>
            <span className="text-[11px] text-slate-400">
              {filteredTemplates.length} / {templates.length}
            </span>
          </div>

          <input
            type="search"
            placeholder="ค้นหาชื่อ template หรือโฟลเดอร์..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-1.5 text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
          />

          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { id: 'all', label: `All (${counts.all})` },
                { id: 'custom', label: `Custom (${counts.custom})` },
                { id: 'git', label: `Git (${counts.git})` },
              ] as const
            ).map((pill) => (
              <button
                key={pill.id}
                type="button"
                onClick={() => setSourceFilter(pill.id)}
                className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  sourceFilter === pill.id
                    ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-500/40'
                    : 'bg-surface-950 text-slate-400 hover:bg-surface-800 hover:text-slate-200'
                }`}
              >
                {pill.label}
              </button>
            ))}
          </div>

          {loading ? (
            <div className="py-6 text-center text-xs text-slate-400">Loading templates...</div>
          ) : folderTree.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-400">
              {templates.length === 0
                ? 'ยังไม่มี Template — ซิงก์จาก Git Source หรือสร้าง Custom Template ใหม่'
                : 'ไม่พบ Template ที่ตรงกับเงื่อนไขการค้นหา'}
            </div>
          ) : (
            <div className="space-y-2 text-xs">
              {folderTree.map(({ folder, items }) => {
                const isOpen = expandedFolders[folder] ?? true;
                return (
                  <div
                    key={folder}
                    className="rounded border border-slate-800/80 bg-surface-950/50"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedFolders((prev) => ({ ...prev, [folder]: !isOpen }))
                      }
                      className="flex w-full items-center justify-between px-3 py-2 text-left font-mono font-medium text-slate-300 hover:text-white"
                    >
                      <span className="truncate">
                        {isOpen ? '▾' : '▸'} {folder}
                      </span>
                      <span className="ml-2 shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                        {items.length}
                      </span>
                    </button>
                    {isOpen && (
                      <div className="border-t border-slate-800/70 p-1.5 space-y-1">
                        {items.map((tmpl) => {
                          const selected = tmpl.id === selectedTemplateId;
                          return (
                            <div
                              key={tmpl.id}
                              className={`group flex items-center gap-1 rounded px-2 py-1.5 transition-colors ${
                                selected
                                  ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-500/40'
                                  : 'text-slate-300 hover:bg-surface-800 hover:text-white'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => selectTemplate(tmpl)}
                                className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left font-mono"
                              >
                                <span className="truncate">{tmpl.name}</span>
                                {tmpl.sourceId && (
                                  <span className="shrink-0 rounded bg-slate-800 px-1 text-[10px] text-slate-400">
                                    git
                                  </span>
                                )}
                              </button>
                              <button
                                type="button"
                                title="Delete template"
                                aria-label={`Delete ${tmpl.name}`}
                                onClick={() => setDeleteTemplateTarget(tmpl)}
                                className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-slate-500 opacity-70 hover:bg-rose-950/60 hover:text-rose-300 group-hover:opacity-100"
                              >
                                ×
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Editor & Pipeline Summary */}
        <div className="rounded-lg border border-slate-800 bg-surface-900 p-5 lg:col-span-8">
          <form onSubmit={handleSaveTemplate} className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <h2 className="text-sm font-semibold text-white">
                  {selectedTemplateId ? 'Edit Template' : 'New Custom Template'}
                </h2>
                {isDirty && (
                  <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                    Unsaved changes
                  </span>
                )}
                {liveValidation && (
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                      liveValidation.valid
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-rose-500/15 text-rose-300'
                    }`}
                  >
                    {liveValidation.valid ? 'Live check: Valid' : 'Live check: Issues'}
                  </span>
                )}
              </div>

              {selectedTemplate && (
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`/scans/new?templateId=${encodeURIComponent(selectedTemplate.id)}`}
                    className="rounded-md border border-cyan-500/40 bg-cyan-950/40 px-2.5 py-1 text-xs font-medium text-cyan-200 hover:bg-cyan-900/50"
                  >
                    Use in New Scan
                  </Link>
                  <button
                    type="button"
                    onClick={() => startDuplicateOrFork(selectedTemplate)}
                    className="rounded-md border border-slate-700 bg-surface-950 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-surface-800"
                  >
                    {selectedTemplate.sourceId ? 'Fork as Custom' : 'Duplicate'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeleteTemplateTarget(selectedTemplate)}
                    className="rounded-md border border-rose-500/40 bg-rose-950/30 px-2.5 py-1 text-xs font-medium text-rose-300 hover:bg-rose-950/60"
                  >
                    Delete
                  </button>
                </div>
              )}
            </div>

            {/* Git-synced Warning Banner */}
            {selectedTemplate?.sourceId && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/40 bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-200">
                <span>
                  Template นี้ซิงก์มาจาก Git Repository — หากแก้ไขตรงนี้จะถูกเขียนทับเมื่อกด Sync รอบถัดไป
                </span>
                <button
                  type="button"
                  onClick={() => startDuplicateOrFork(selectedTemplate)}
                  className="shrink-0 rounded border border-amber-400/50 bg-amber-900/40 px-2.5 py-1 text-xs font-semibold text-amber-100 hover:bg-amber-900/70"
                >
                  Fork as Custom
                </button>
              </div>
            )}

            {/* Pipeline Summary Bar */}
            {liveValidation?.pipeline && (
              <div className="rounded-md border border-slate-800 bg-surface-950/70 p-3 space-y-2 text-xs">
                <div className="flex flex-wrap items-center gap-2 text-slate-400">
                  <span className="font-semibold text-slate-300">Pipeline Summary:</span>
                  <span>{liveValidation.pipeline.stages.length} stage(s)</span>
                  <span>•</span>
                  <span>{liveValidation.pipeline.jobCount} job(s)</span>
                </div>
                {liveValidation.pipeline.jobs.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {liveValidation.pipeline.jobs.map((job) => (
                      <div
                        key={job.name}
                        className="inline-flex max-w-full items-center gap-1.5 rounded border border-slate-800 bg-surface-900 px-2 py-1 font-mono text-[11px]"
                      >
                        <span className="font-semibold text-cyan-300">{job.name}</span>
                        <span className="text-slate-500">({job.stage})</span>
                        {job.image && (
                          <span className="truncate text-slate-400" title={job.image}>
                            {job.image}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Folder Path
                </label>
                <input
                  type="text"
                  required
                  value={editorFolderPath}
                  onChange={(e) => setEditorFolderPath(e.target.value)}
                  className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-1.5 font-mono text-xs text-white focus:border-cyan-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Template Name
                </label>
                <input
                  type="text"
                  required
                  value={editorName}
                  onChange={(e) => setEditorName(e.target.value)}
                  className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-1.5 font-mono text-xs text-white focus:border-cyan-500 focus:outline-none"
                />
              </div>
            </div>

            <YamlEditor
              value={editorYaml}
              onChange={setEditorYaml}
              autoValidate
              onValidationChange={setLiveValidation}
              height="420px"
            />

            <div className="flex flex-wrap items-center justify-end gap-3">
              <button
                type="submit"
                disabled={savingTemplate || unauthorized}
                className="rounded-md bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
              >
                {savingTemplate
                  ? 'Saving...'
                  : selectedTemplateId
                    ? 'Update Template'
                    : 'Save Custom Template'}
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* Delete Template Confirmation Modal */}
      {deleteTemplateTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-lg border border-slate-700 bg-surface-900 p-5 space-y-4 shadow-xl">
            <h3 className="text-base font-semibold text-white">ยืนยันการลบ Template</h3>
            <p className="text-xs leading-relaxed text-slate-300">
              ต้องการลบ Template{' '}
              <span className="font-mono font-semibold text-rose-300">
                {deleteTemplateTarget.folderPath}/{deleteTemplateTarget.name}
              </span>{' '}
              หรือไม่? ประวัติการสแกนเดิมที่เคยใช้ Template นี้จะยังคงอยู่
            </p>
            {deleteModalError && (
              <div className="rounded-md border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
                {deleteModalError}
              </div>
            )}
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deletingTemplate}
                onClick={() => {
                  setDeleteTemplateTarget(null);
                  setDeleteModalError(null);
                }}
                className="rounded-md border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-surface-800"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                disabled={deletingTemplate}
                onClick={() => void handleConfirmDeleteTemplate()}
                className="rounded-md bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
              >
                {deletingTemplate ? 'กำลังลบ...' : 'ลบ Template'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Git Source Confirmation Modal */}
      {deleteSourceTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-lg border border-slate-700 bg-surface-900 p-5 space-y-4 shadow-xl">
            <h3 className="text-base font-semibold text-white">ยืนยันการลบ Git Template Source</h3>
            <p className="text-xs leading-relaxed text-slate-300">
              ต้องการลบ Git Source{' '}
              <span className="font-semibold text-rose-300">{deleteSourceTarget.name}</span>{' '}
              หรือไม่?
            </p>
            {deleteSourceTemplateCount > 0 && (
              <label className="flex items-start gap-2 rounded-md border border-slate-800 bg-surface-950 p-3 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={deleteSourceCascade}
                  onChange={(e) => setDeleteSourceCascade(e.target.checked)}
                  className="mt-0.5 rounded border-slate-600 bg-surface-900 text-rose-500"
                />
                <span>
                  ลบ Template ที่ซิงก์มาจาก Source นี้ด้วย ({deleteSourceTemplateCount} รายการ)
                  <span className="block text-[11px] text-slate-500">
                    หากไม่ติ๊ก Template เดิมจะถูกเก็บไว้เป็น Custom Template
                  </span>
                </span>
              </label>
            )}
            {deleteModalError && (
              <div className="rounded-md border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
                {deleteModalError}
              </div>
            )}
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deletingSource}
                onClick={() => {
                  setDeleteSourceTarget(null);
                  setDeleteSourceCascade(false);
                  setDeleteModalError(null);
                }}
                className="rounded-md border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-surface-800"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                disabled={deletingSource}
                onClick={() => void handleConfirmDeleteSource()}
                className="rounded-md bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
              >
                {deletingSource ? 'กำลังลบ...' : 'ลบ Source'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
