'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import React, { useCallback, useEffect, useState } from 'react';
import {
  api,
  ApiError,
  type CredentialRecord,
  type ProjectGroupRecord,
  type ProjectRecord,
  type ScanRecord,
  type TemplateRecord,
} from '@/lib/api';
import { ProjectFormModal } from '@/components/ProjectFormModal';
import { ProjectMembersCard } from '@/components/ProjectMembersCard';
import { NotificationChannelsCard } from '@/components/NotificationChannelsCard';
import { ProjectSecretsCard } from '@/components/ProjectSecretsCard';
import { ScanSchedulesCard } from '@/components/ScanSchedulesCard';
import { canScan, defaultCredentialLabel, roleLabel } from '@/lib/project-roles';
import { toBrowsableRepoUrl } from '@/lib/repo-url';

function statusBadgeClass(status: string): string {
  switch (status.toLowerCase()) {
    case 'completed':
    case 'success':
      return 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/40';
    case 'running':
      return 'bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/40';
    case 'queued':
    case 'pending':
      return 'bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/40';
    case 'failed':
    case 'error':
      return 'bg-rose-500/15 text-rose-300 ring-1 ring-rose-500/40';
    case 'cancelled':
      return 'bg-slate-500/20 text-slate-300 ring-1 ring-slate-500/40';
    default:
      return 'bg-slate-700/60 text-slate-300 ring-1 ring-slate-600';
  }
}

export default function ProjectDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const projectId = params?.id;

  const [project, setProject] = useState<ProjectRecord | null>(null);
  const [scans, setScans] = useState<ScanRecord[]>([]);
  const [credentials, setCredentials] = useState<CredentialRecord[]>([]);
  const [templates, setTemplates] = useState<TemplateRecord[]>([]);
  const [groups, setGroups] = useState<ProjectGroupRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);

  const loadData = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setError(null);
    try {
      const [detailRes, credRes, tmplRes, groupRes] = await Promise.all([
        api.getProject(projectId),
        api.listCredentials(),
        api.listTemplates(),
        api.listProjectGroups(),
      ]);
      setProject(detailRes.project);
      setScans(detailRes.scans);
      setCredentials(credRes.credentials);
      setTemplates(tmplRes.templates);
      setGroups(groupRes.groups);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setError('ไม่พบโปรเจกต์ที่ต้องการ');
      } else {
        setError(err instanceof Error ? err.message : 'ไม่สามารถโหลดข้อมูลโปรเจกต์ได้');
      }
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleDelete() {
    if (!project) return;
    if (!window.confirm(`ยืนยันการลบโปรเจกต์ "${project.name}"? โปรเจกต์จะหายจากรายการของสมาชิกทุกคน แต่ละคนจะเหลือเฉพาะประวัติสแกนที่ตัวเองสั่ง`)) {
      return;
    }
    try {
      await api.deleteProject(project.id);
      router.push('/projects');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ไม่สามารถลบโปรเจกต์ได้');
    }
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/projects"
          className="text-xs font-medium text-cyan-400 hover:text-cyan-300 hover:underline"
        >
          ← กลับไปหน้ารายการ Projects
        </Link>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 p-4 text-sm text-rose-200">
          {error}
        </div>
      )}

      {loading ? (
        <div className="rounded-lg border border-slate-800 bg-surface-900 p-10 text-center text-sm text-slate-400">
          กำลังโหลดข้อมูลโปรเจกต์...
        </div>
      ) : project ? (
        <>
          {/* Project Header */}
          {(() => {
            const repoHref = toBrowsableRepoUrl(project.repoUrl);
            return (
              <div className="rounded-xl border border-slate-800 bg-surface-900 p-6">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0 space-y-1">
                    <h1 className="break-words text-2xl font-bold tracking-tight text-white">{project.name}</h1>
                    <p className="text-xs text-slate-400">
                      สิทธิ์ของคุณ: {project.isMember ? roleLabel(project.role) : 'Admin'}
                    </p>
                    {repoHref ? (
                      <a
                        href={repoHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="เปิด Repository ในแท็บใหม่"
                        className="inline-flex max-w-full items-center gap-1.5 break-all font-mono text-xs text-cyan-300 hover:text-cyan-200 hover:underline"
                      >
                        <span className="break-all">{project.repoUrl}</span>
                        <svg
                          aria-hidden="true"
                          viewBox="0 0 16 16"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          className="h-3.5 w-3.5 shrink-0"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            d="M6.5 3.5H3.75A1.25 1.25 0 0 0 2.5 4.75v7.5A1.25 1.25 0 0 0 3.75 13.5h7.5a1.25 1.25 0 0 0 1.25-1.25V9.5M9.5 2.5h4v4M13.5 2.5 7.5 8.5"
                          />
                        </svg>
                      </a>
                    ) : (
                      <p className="break-all font-mono text-xs text-cyan-300">{project.repoUrl}</p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {canScan(project.role) && (
                      <Link
                        href={`/scans/new?projectId=${project.id}`}
                        className="inline-flex items-center whitespace-nowrap rounded-md bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500"
                      >
                        + สแกนโปรเจกต์นี้
                      </Link>
                    )}
                    {repoHref && (
                      <a
                        href={repoHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-700 bg-surface-800 px-3 py-2 text-xs font-medium text-slate-200 hover:border-cyan-500/50 hover:text-cyan-300"
                      >
                        <span>เปิด Repo</span>
                        <svg
                          aria-hidden="true"
                          viewBox="0 0 16 16"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          className="h-3.5 w-3.5 shrink-0"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            d="M6.5 3.5H3.75A1.25 1.25 0 0 0 2.5 4.75v7.5A1.25 1.25 0 0 0 3.75 13.5h7.5a1.25 1.25 0 0 0 1.25-1.25V9.5M9.5 2.5h4v4M13.5 2.5 7.5 8.5"
                          />
                        </svg>
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => setModalOpen(true)}
                      className="inline-flex items-center whitespace-nowrap rounded-md border border-slate-700 bg-surface-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-surface-700"
                    >
                      {project.role === 'viewer' ? 'จัดกลุ่ม' : 'แก้ไข'}
                    </button>
                    {project.role === 'owner' && (
                    <button
                      type="button"
                      onClick={() => void handleDelete()}
                      className="inline-flex items-center whitespace-nowrap rounded-md border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs font-medium text-rose-300 hover:bg-rose-950/60"
                    >
                      ลบ
                    </button>
                    )}
                  </div>
                </div>

            <div className="mt-5 grid grid-cols-1 gap-3 border-t border-slate-800 pt-4 sm:grid-cols-3">
              <div className="rounded-lg bg-surface-950/70 p-3">
                <div className="text-[11px] uppercase tracking-wider text-slate-400">
                  Default Branch
                </div>
                <div className="mt-1 font-mono text-sm font-medium text-white">
                  {project.defaultBranch}
                </div>
              </div>
              <div className="rounded-lg bg-surface-950/70 p-3">
                <div className="text-[11px] uppercase tracking-wider text-slate-400">
                  Default Template
                </div>
                <div className="mt-1 truncate text-sm font-medium text-white">
                  {project.defaultTemplateName ?? '.gitlab-ci.yml ของ Repo'}
                </div>
              </div>
              <div className="rounded-lg bg-surface-950/70 p-3">
                <div className="text-[11px] uppercase tracking-wider text-slate-400">
                  Default Credential
                </div>
                <div className="mt-1 truncate text-sm font-medium text-white">
                  {defaultCredentialLabel(project)}
                </div>
              </div>
            </div>
          </div>
            );
          })()}

          <ProjectMembersCard
            projectId={project.id}
            canManage={project.role === 'owner'}
            onOwnRoleChanged={() => void loadData()}
            onLeft={() => router.push('/projects')}
          />

          {canScan(project.role) && <ProjectSecretsCard projectId={project.id} />}

          <ScanSchedulesCard project={project} credentials={credentials} templates={templates} />
          <NotificationChannelsCard projectId={project.id} canManage={project.role === 'owner'} />

          {/* Scan History Table */}
          <div className="overflow-hidden rounded-xl border border-slate-800 bg-surface-900">
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
              <h2 className="text-sm font-semibold text-white">ประวัติการสแกนของโปรเจกต์นี้</h2>
              <span className="text-xs text-slate-400">{scans.length} รายการ</span>
            </div>

            {scans.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-400">
                ยังไม่มีประวัติการสแกนสำหรับโปรเจกต์นี้{' '}
                {canScan(project.role) && (
                  <Link
                    href={`/scans/new?projectId=${project.id}`}
                    className="text-cyan-400 underline hover:text-cyan-300"
                  >
                    เริ่มสแกนครั้งแรก
                  </Link>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-800 text-left text-sm">
                  <thead className="bg-surface-800/60 text-xs uppercase text-slate-400">
                    <tr>
                      <th className="px-5 py-3 font-medium">Branch / Commit</th>
                      <th className="px-5 py-3 font-medium">Status</th>
                      <th className="px-5 py-3 font-medium">Severity Summary</th>
                      <th className="px-5 py-3 font-medium">Created</th>
                      <th className="px-5 py-3 text-right font-medium">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {scans.map((scan) => {
                      const counts = scan.summaryCountsJson ?? {};
                      return (
                        <tr key={scan.id} className="hover:bg-surface-800/40">
                          <td className="px-5 py-3.5">
                            <div className="font-mono text-xs font-medium text-slate-200">
                              {scan.branch}
                            </div>
                            {scan.commitSha && (
                              <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                                {scan.commitSha.slice(0, 10)}
                              </div>
                            )}
                            {scan.trigger === 'schedule' && (
                              <div className="mt-0.5 text-[11px] text-slate-400">ตั้งเวลา</div>
                            )}
                          </td>
                          <td className="px-5 py-3.5">
                            <span
                              className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ${statusBadgeClass(
                                scan.status,
                              )}`}
                            >
                              {scan.status}
                            </span>
                          </td>
                          <td className="px-5 py-3.5">
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
                              <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-rose-300">
                                C: {counts.critical ?? 0}
                              </span>
                              <span className="rounded bg-orange-500/20 px-1.5 py-0.5 text-orange-300">
                                H: {counts.high ?? 0}
                              </span>
                              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-amber-300">
                                M: {counts.medium ?? 0}
                              </span>
                              <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-sky-300">
                                L: {counts.low ?? 0}
                              </span>
                              <span className="rounded bg-slate-600/30 px-1.5 py-0.5 text-slate-300">
                                I: {counts.info ?? 0}
                              </span>
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-5 py-3.5 text-xs text-slate-400">
                            {new Date(scan.createdAt).toLocaleString()}
                          </td>
                          <td className="whitespace-nowrap px-5 py-3.5 text-right">
                            <Link
                              href={`/scans/${scan.id}`}
                              className="inline-flex shrink-0 items-center whitespace-nowrap rounded border border-slate-700 bg-surface-800 px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-cyan-500/50 hover:text-cyan-300"
                            >
                              View Details
                            </Link>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <ProjectFormModal
            open={modalOpen}
            editingProject={project}
            credentials={credentials}
            templates={templates}
            groups={groups}
            onClose={() => setModalOpen(false)}
            onSaved={() => void loadData()}
          />
        </>
      ) : null}
    </div>
  );
}
