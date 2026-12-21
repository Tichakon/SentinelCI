'use client';

import Link from 'next/link';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError, type ProjectRecord, type ScanRecord } from '@/lib/api';

const PAGE_SIZE_OPTIONS = [10, 20, 50] as const;

function buildPageNumbers(currentPage: number, totalPages: number): Array<number | 'ellipsis'> {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const pages: Array<number | 'ellipsis'> = [1];
  const start = Math.max(2, currentPage - 1);
  const end = Math.min(totalPages - 1, currentPage + 1);
  if (start > 2) pages.push('ellipsis');
  for (let p = start; p <= end; p++) pages.push(p);
  if (end < totalPages - 1) pages.push('ellipsis');
  pages.push(totalPages);
  return pages;
}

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

export default function DashboardPage() {
  const [scans, setScans] = useState<ScanRecord[]>([]);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [unauthorized, setUnauthorized] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(10);

  const loadScans = useCallback(async () => {
    setLoading(true);
    setError(null);
    setUnauthorized(false);
    try {
      const [scanRes, projectRes] = await Promise.all([api.listScans(), api.listProjects()]);
      setScans(scanRes.scans);
      setProjects(projectRes.projects);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setUnauthorized(true);
      } else {
        setError(err instanceof Error ? err.message : 'Failed to load scans');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadScans();
  }, [loadScans]);

  // Summary cards use each project's latest *completed* scan only.
  // Re-scanning a project replaces its numbers instead of adding to them.
  const scannedProjects = projects.filter((p) => (p.scanCount ?? 0) > 0).length;
  const activeScans = scans.filter(
    (s) => s.status === 'running' || s.status === 'queued',
  ).length;
  const latestCompletedScans = projects
    .map((p) => p.latestCompletedScan)
    .filter((s): s is NonNullable<typeof s> => s != null);
  const projectsWithCompleted = latestCompletedScans.length;
  const latestCompletedIds = new Set(latestCompletedScans.map((s) => s.id));
  const criticalHighTotal = latestCompletedScans.reduce((acc, s) => {
    const counts = s.summaryCountsJson;
    return acc + (counts?.critical ?? 0) + (counts?.high ?? 0);
  }, 0);

  const totalPages = Math.max(1, Math.ceil(scans.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * pageSize;
  const paginatedScans = useMemo(
    () => scans.slice(startIdx, startIdx + pageSize),
    [scans, startIdx, pageSize],
  );
  const pageNumbers = useMemo(
    () => buildPageNumbers(safePage, totalPages),
    [safePage, totalPages],
  );
  const rangeStart = scans.length === 0 ? 0 : startIdx + 1;
  const rangeEnd = Math.min(startIdx + pageSize, scans.length);

  useEffect(() => {
    if (page > totalPages) {
      setPage(totalPages);
    }
  }, [page, totalPages]);

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">Security Dashboard</h1>
          <p className="mt-1 text-sm text-slate-400">
            Monitor GitLab CI security pipeline runs, severity summaries, and external tracker syncs.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => void loadScans()}
            className="rounded-md border border-slate-700 bg-surface-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-surface-700"
          >
            Refresh
          </button>
          <Link
            href="/scans/new"
            className="rounded-md bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500"
          >
            Start New Scan
          </Link>
        </div>
      </div>

      {unauthorized && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 p-5 text-sm text-amber-200">
          <div className="font-semibold text-amber-300">Authentication Required</div>
          <p className="mt-1 text-amber-200/90">
            Sign in or register an admin account in Settings to view and launch security scans.
          </p>
          <Link
            href="/settings"
            className="mt-3 inline-block rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
          >
            Go to Settings &amp; Sign In
          </Link>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 p-4 text-sm text-rose-200">
          {error}
        </div>
      )}

      {/* Quick Stats */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-slate-800 bg-surface-900 p-4">
          <div className="text-xs font-medium uppercase tracking-wider text-slate-400">
            Projects Scanned
          </div>
          <div className="mt-2 text-3xl font-bold text-white">{scannedProjects}</div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-surface-900 p-4">
          <div className="text-xs font-medium uppercase tracking-wider text-slate-400">
            Active (Queued / Running)
          </div>
          <div className="mt-2 text-3xl font-bold text-sky-400">{activeScans}</div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-surface-900 p-4">
          <div className="text-xs font-medium uppercase tracking-wider text-slate-400">
            Projects with Completed Scan
          </div>
          <div className="mt-2 text-3xl font-bold text-emerald-400">{projectsWithCompleted}</div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-surface-900 p-4">
          <div className="text-xs font-medium uppercase tracking-wider text-slate-400">
            Critical + High (Latest per Project)
          </div>
          <div className="mt-2 text-3xl font-bold text-rose-400">{criticalHighTotal}</div>
        </div>
      </div>
      <p className="-mt-3 text-xs text-slate-500">
        Summary counts use each project&apos;s latest completed scan. Re-running a scan replaces its
        numbers instead of adding to them. Projects without a completed scan are not counted.
      </p>

      {/* Recent Scans Table */}
      <div className="overflow-hidden rounded-lg border border-slate-800 bg-surface-900">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-5 py-4">
          <h2 className="text-sm font-semibold text-white">Recent Scans</h2>
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
            <span>
              {scans.length > 0
                ? `แสดง ${rangeStart}–${rangeEnd} จาก ${scans.length} รายการ`
                : '0 records'}
            </span>
            <label className="inline-flex items-center gap-1.5">
              <span className="text-slate-500">ต่อหน้า:</span>
              <select
                aria-label="จำนวนรายการต่อหน้า"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                className="rounded border border-slate-700 bg-surface-800 px-2 py-1 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
              >
                {PAGE_SIZE_OPTIONS.map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>

        {loading ? (
          <div className="p-8 text-center text-sm text-slate-400">Loading recent scans...</div>
        ) : scans.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">
            No scans yet.{' '}
            <Link href="/scans/new" className="text-cyan-400 underline hover:text-cyan-300">
              Launch your first security scan
            </Link>
            .
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-800 text-left text-sm">
              <thead className="bg-surface-800/60 text-xs uppercase text-slate-400">
                <tr>
                  <th className="px-5 py-3 font-medium">Repository</th>
                  <th className="px-5 py-3 font-medium">Branch</th>
                  <th className="px-5 py-3 font-medium">Status</th>
                  <th className="px-5 py-3 font-medium">Severity Summary</th>
                  <th className="px-5 py-3 font-medium">Created</th>
                  <th className="px-5 py-3 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {paginatedScans.map((scan) => {
                  const counts = scan.summaryCountsJson ?? {};
                  return (
                    <tr key={scan.id} className="hover:bg-surface-800/40">
                      <td className="px-5 py-3.5">
                        <Link
                          href={`/scans/${scan.id}`}
                          className="break-all font-mono text-xs font-medium text-cyan-300 hover:underline"
                        >
                          {scan.repoUrl}
                        </Link>
                        {latestCompletedIds.has(scan.id) && (
                          <span className="ml-2 inline-flex items-center whitespace-nowrap rounded bg-emerald-500/15 px-1.5 py-0.5 align-middle text-[10px] font-semibold uppercase text-emerald-300 ring-1 ring-emerald-500/40">
                            Latest
                          </span>
                        )}
                        {scan.commitSha && (
                          <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                            {scan.commitSha.slice(0, 10)}
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-5 py-3.5 font-mono text-xs text-slate-300">
                        {scan.branch}
                      </td>
                      <td className="whitespace-nowrap px-5 py-3.5">
                        <span
                          className={`inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ${statusBadgeClass(
                            scan.status,
                          )}`}
                        >
                          {scan.status}
                        </span>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
                          <span className="whitespace-nowrap rounded bg-rose-500/20 px-1.5 py-0.5 text-rose-300">
                            C: {counts.critical ?? 0}
                          </span>
                          <span className="whitespace-nowrap rounded bg-orange-500/20 px-1.5 py-0.5 text-orange-300">
                            H: {counts.high ?? 0}
                          </span>
                          <span className="whitespace-nowrap rounded bg-amber-500/20 px-1.5 py-0.5 text-amber-300">
                            M: {counts.medium ?? 0}
                          </span>
                          <span className="whitespace-nowrap rounded bg-sky-500/20 px-1.5 py-0.5 text-sky-300">
                            L: {counts.low ?? 0}
                          </span>
                          <span className="whitespace-nowrap rounded bg-slate-600/30 px-1.5 py-0.5 text-slate-300">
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

        {!loading && scans.length > 0 && totalPages > 1 && (
          <div className="flex flex-col gap-3 border-t border-slate-800 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-xs text-slate-400">
              หน้า {safePage} / {totalPages} (ทั้งหมด {scans.length} รายการ)
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center whitespace-nowrap rounded border border-slate-700 bg-surface-800 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-surface-700 disabled:cursor-not-allowed disabled:opacity-40"
              >
                ← ก่อนหน้า
              </button>
              {pageNumbers.map((item, idx) =>
                item === 'ellipsis' ? (
                  <span key={`ellipsis-${idx}`} className="px-1.5 text-xs text-slate-500">
                    …
                  </span>
                ) : (
                  <button
                    key={item}
                    type="button"
                    onClick={() => setPage(item)}
                    aria-current={item === safePage ? 'page' : undefined}
                    className={`inline-flex min-w-[2rem] items-center justify-center rounded px-2 py-1 text-xs font-medium ${
                      item === safePage
                        ? 'bg-cyan-600 text-white'
                        : 'border border-slate-700 bg-surface-800 text-slate-300 hover:bg-surface-700'
                    }`}
                  >
                    {item}
                  </button>
                ),
              )}
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex items-center whitespace-nowrap rounded border border-slate-700 bg-surface-800 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-surface-700 disabled:cursor-not-allowed disabled:opacity-40"
              >
                ถัดไป →
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
