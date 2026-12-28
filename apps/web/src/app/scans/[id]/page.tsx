'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  ApiError,
  fetchEngagementReportBlob,
  fetchScanArtifactBlob,
  subscribeScanLogStream,
  type ScanArtifactRecord,
  type ScanComparison,
  type ScanFindingRecord,
  type ScanJobRecord,
  type ScanRecord,
} from '@/lib/api';
import { canScan } from '@/lib/project-roles';
import { EolStatusCard } from '@/components/EolStatusCard';
import { ReadinessCard } from '@/components/ReadinessCard';
import { ScanComparisonCard, type FindingView } from '@/components/ScanComparisonCard';
import { formatLogEvent } from '@/lib/log-stream-format';
import { groupJobsByStage, type StageAggregateStatus } from '@/lib/pipeline-stages';

function stageDotClass(status: StageAggregateStatus): string {
  switch (status) {
    case 'success':
      return 'bg-emerald-400';
    case 'failed':
      return 'bg-rose-400';
    case 'running':
      return 'bg-cyan-400 animate-pulse';
    case 'cancelled':
      return 'bg-amber-400';
    default:
      return 'bg-slate-500';
  }
}

type ActiveTab = 'logs' | 'artifacts' | 'report';

interface ArtifactPreviewState {
  name: string;
  path: string;
  blob: Blob;
  url: string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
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

function severityBadgeClass(severity: string): string {
  switch (severity.toLowerCase()) {
    case 'critical':
      return 'bg-rose-500/20 text-rose-300 ring-1 ring-rose-500/40';
    case 'high':
      return 'bg-orange-500/20 text-orange-300 ring-1 ring-orange-500/40';
    case 'medium':
      return 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/40';
    case 'low':
      return 'bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40';
    default:
      return 'bg-slate-600/30 text-slate-300 ring-1 ring-slate-500/40';
  }
}

export default function ScanDetailPage() {
  const params = useParams<{ id: string }>();
  const scanId = params?.id ?? '';

  const [scan, setScan] = useState<ScanRecord | null>(null);
  const [jobs, setJobs] = useState<ScanJobRecord[]>([]);
  const stageGroups = useMemo(() => groupJobsByStage(jobs), [jobs]);
  const [findings, setFindings] = useState<ScanFindingRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<ActiveTab>('logs');
  const [logLines, setLogLines] = useState<string[]>([]);
  const [sseStatus, setSseStatus] = useState<'connecting' | 'connected' | 'disconnected'>(
    'disconnected',
  );
  const [autoScroll, setAutoScroll] = useState(true);
  const logContainerRef = useRef<HTMLPreElement | null>(null);
  const [selectedJobLog, setSelectedJobLog] = useState<string | null>(null);
  const [jobLogContent, setJobLogContent] = useState<string>('');
  const [jobLogLoading, setJobLogLoading] = useState(false);
  const [jobLogTruncated, setJobLogTruncated] = useState(false);
  const autoSelectedJobRef = useRef(false);

  // Report filters
  const [severityFilter, setSeverityFilter] = useState<string>('all');
  const [toolFilter, setToolFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const [comparison, setComparison] = useState<ScanComparison | null | undefined>(undefined);
  const [findingView, setFindingView] = useState<FindingView>('all');

  const [mayScan, setMayScan] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [retryingDojo, setRetryingDojo] = useState(false);
  const [downloadingReport, setDownloadingReport] = useState<'html' | 'pdf' | 'csv' | null>(null);

  // Artifacts
  const [artifacts, setArtifacts] = useState<ScanArtifactRecord[]>([]);
  const [artifactsLoading, setArtifactsLoading] = useState(false);
  const [artifactsError, setArtifactsError] = useState<string | null>(null);
  const [artifactsRetentionExpired, setArtifactsRetentionExpired] = useState(false);
  const [artifactsRetentionDays, setArtifactsRetentionDays] = useState<number | null>(null);
  const [artifactBusyPath, setArtifactBusyPath] = useState<string | null>(null);
  const [artifactPreview, setArtifactPreview] = useState<ArtifactPreviewState | null>(null);

  const fetchScan = useCallback(async () => {
    if (!scanId) return;
    try {
      const res = await api.getScan(scanId);
      setScan(res.scan);
      setJobs(res.jobs);
      setFindings(res.findings);
      setMayScan(canScan(res.viewer.role));
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setError('Unauthorized. Please sign in via Settings.');
      } else {
        setError(err instanceof Error ? err.message : 'Failed to load scan details');
      }
    } finally {
      setLoading(false);
    }
  }, [scanId]);

  useEffect(() => {
    void fetchScan();
  }, [fetchScan]);

  // Poll while scan is active so jobs & report summary stay fresh
  useEffect(() => {
    if (!scan || (scan.status !== 'queued' && scan.status !== 'running')) {
      return;
    }
    const timer = setInterval(() => {
      void fetchScan();
    }, 4000);
    return () => clearInterval(timer);
  }, [scan, fetchScan]);

  const fetchArtifacts = useCallback(
    async (silent = false) => {
      if (!scanId) return;
      if (!silent) {
        setArtifactsLoading(true);
      }
      try {
        const res = await api.listScanArtifacts(scanId);
        setArtifacts(res.artifacts);
        setArtifactsRetentionExpired(Boolean(res.retentionExpired));
        setArtifactsRetentionDays(res.retentionDays ?? null);
        setArtifactsError(null);
      } catch (err) {
        setArtifactsError(err instanceof Error ? err.message : 'Failed to load artifacts');
      } finally {
        if (!silent) {
          setArtifactsLoading(false);
        }
      }
    },
    [scanId],
  );

  const fetchArtifactsRef = useRef(fetchArtifacts);
  fetchArtifactsRef.current = fetchArtifacts;

  // Count jobs that have finished so we refresh artifacts incrementally during a running scan
  const settledJobsCount = useMemo(
    () => jobs.filter((j) => j.status !== 'pending' && j.status !== 'running').length,
    [jobs],
  );

  // Load artifact list once the scan is known and refresh as each job settles or scan status changes
  const scanStatus = scan?.status;
  useEffect(() => {
    if (!scanId || !scanStatus) return;
    void fetchArtifacts(artifacts.length > 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanId, scanStatus, settledJobsCount, fetchArtifacts]);

  // Findings are complete only once the scan has ended
  useEffect(() => {
    if (!scanId || (scanStatus !== 'completed' && scanStatus !== 'failed')) return;
    let ignore = false;
    api
      .getScanComparison(scanId)
      .then((res) => {
        if (!ignore) setComparison(res.comparison);
      })
      .catch(() => undefined); // The report stays usable without it
    return () => {
      ignore = true;
    };
  }, [scanId, scanStatus]);

  // Also refresh when switching to the Artifacts tab while a scan is still running
  useEffect(() => {
    if (activeTab === 'artifacts' && scanStatus === 'running') {
      void fetchArtifacts(true);
    }
  }, [activeTab, scanStatus, fetchArtifacts]);

  // Release the preview object URL when the preview closes or is replaced
  useEffect(() => {
    if (!artifactPreview) return;
    const url = artifactPreview.url;
    return () => URL.revokeObjectURL(url);
  }, [artifactPreview]);

  // Close the preview modal with the Escape key
  useEffect(() => {
    if (!artifactPreview) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setArtifactPreview(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [artifactPreview]);

  // Real-time SSE log subscription — only open while the scan is active (queued/running)
  const isScanActive = scanStatus === 'queued' || scanStatus === 'running';
  useEffect(() => {
    if (!scanId || !isScanActive) {
      setSseStatus('disconnected');
      return;
    }

    setSseStatus('connecting');
    const unsubscribe = subscribeScanLogStream(scanId, {
      onStatusChange: (status) => setSseStatus(status),
      onConnected: (data) => {
        if (data) {
          setLogLines((prev) => [...prev, `[stream connected] ${data}`]);
        }
      },
      onMessage: (raw) => {
        try {
          const parsed = JSON.parse(raw) as {
            type?: string;
            status?: string;
          };
          if (parsed.type === 'artifacts_updated') {
            void fetchArtifactsRef.current(true);
            return;
          }
          if (
            parsed.type === 'job_status' &&
            parsed.status &&
            parsed.status !== 'pending' &&
            parsed.status !== 'running'
          ) {
            void fetchArtifactsRef.current(true);
          }
        } catch {
          // Non-JSON payload; handled by formatLogEvent below.
        }
        const formattedLines = formatLogEvent(raw);
        if (formattedLines.length > 0) {
          setLogLines((prev) => [...prev, ...formattedLines]);
        }
      },
    });

    return () => {
      unsubscribe();
    };
  }, [scanId, isScanActive]);

  // Auto-scroll plain-text log viewer
  useEffect(() => {
    if (autoScroll && logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [logLines, autoScroll]);

  // Auto-select failed (or first) job log when viewing a finished scan
  useEffect(() => {
    if (autoSelectedJobRef.current || !scan || jobs.length === 0) return;
    if (scan.status === 'completed' || scan.status === 'failed' || scan.status === 'cancelled') {
      const target = jobs.find((j) => j.status === 'failed') ?? jobs[0];
      if (target) {
        autoSelectedJobRef.current = true;
        setSelectedJobLog(target.jobName);
      }
    }
  }, [scan, jobs]);

  const selectedJobStatus = useMemo(
    () => jobs.find((j) => j.jobName === selectedJobLog)?.status ?? null,
    [jobs, selectedJobLog],
  );

  // Fetch saved per-job log when a job is selected. The worker only writes the
  // log file once the job container exits, so skip the request while the job is
  // still pending/running and re-fetch when its status settles.
  const selectedJobLogReady = selectedJobStatus !== 'pending' && selectedJobStatus !== 'running';
  useEffect(() => {
    if (!scanId || !selectedJobLog || !selectedJobLogReady) return;
    let cancelled = false;
    setJobLogLoading(true);
    api
      .getScanJobLog(scanId, selectedJobLog)
      .then((res) => {
        if (!cancelled) {
          setJobLogContent(res.log);
          setJobLogTruncated(res.truncated);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setJobLogContent(
            `Failed to load job log: ${err instanceof Error ? err.message : 'Unknown error'}`,
          );
          setJobLogTruncated(false);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setJobLogLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [scanId, selectedJobLog, selectedJobLogReady]);

  const severityCounts = useMemo(() => {
    const summary = scan?.summaryCountsJson;
    if (summary && (summary.total ?? 0) > 0) {
      return {
        critical: summary.critical ?? 0,
        high: summary.high ?? 0,
        medium: summary.medium ?? 0,
        low: summary.low ?? 0,
        info: summary.info ?? 0,
      };
    }
    const counts = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
    for (const f of findings) {
      const sev = f.severity.toLowerCase();
      if (sev === 'critical') counts.critical += 1;
      else if (sev === 'high') counts.high += 1;
      else if (sev === 'medium') counts.medium += 1;
      else if (sev === 'low') counts.low += 1;
      else counts.info += 1;
    }
    return counts;
  }, [scan, findings]);

  const distinctTools = useMemo(() => {
    const all = [...findings, ...(comparison?.fixed ?? [])];
    return Array.from(new Set(all.map((f) => f.tool))).sort();
  }, [findings, comparison]);

  const filteredFindings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    // Fixed findings exist only in the earlier scan
    const source = findingView === 'fixed' ? (comparison?.fixed ?? []) : findings;
    return source.filter((f) => {
      if (
        findingView !== 'all' &&
        findingView !== 'fixed' &&
        comparison?.statuses[f.id] !== findingView
      ) {
        return false;
      }
      if (severityFilter !== 'all' && f.severity.toLowerCase() !== severityFilter) {
        return false;
      }
      if (toolFilter !== 'all' && f.tool !== toolFilter) {
        return false;
      }
      if (q) {
        const haystack = [f.title, f.filePath ?? '', f.ruleId ?? '', f.description ?? '', f.tool]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) {
          return false;
        }
      }
      return true;
    });
  }, [findings, comparison, findingView, severityFilter, toolFilter, searchQuery]);

  async function handleCancel() {
    if (!scan) return;
    setCancelling(true);
    setActionMessage(null);
    setError(null);
    try {
      const res = await api.cancelScan(scan.id);
      setScan(res.scan);
      setActionMessage('Scan cancellation requested.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel scan');
    } finally {
      setCancelling(false);
    }
  }

  async function handleRetryDojo() {
    if (!scan) return;
    setRetryingDojo(true);
    setActionMessage(null);
    setError(null);
    try {
      await api.retryDefectDojo(scan.id);
      setActionMessage('DefectDojo sync retry has been queued.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to queue DefectDojo retry');
    } finally {
      setRetryingDojo(false);
    }
  }

  async function handleDownloadEngagementReport(format: 'html' | 'pdf' | 'csv') {
    if (!scan) return;
    setDownloadingReport(format);
    setActionMessage(null);
    setError(null);
    try {
      const { blob, filename } = await fetchEngagementReportBlob(scan.id, format, true);
      triggerBlobDownload(blob, filename);
      setActionMessage(`Downloaded Engagement ${format.toUpperCase()} report (${filename}).`);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : `Failed to download ${format.toUpperCase()} engagement report`,
      );
    } finally {
      setDownloadingReport(null);
    }
  }

  async function handleDownloadArtifact(item: ScanArtifactRecord) {
    if (!scanId) return;
    setArtifactBusyPath(item.path);
    setArtifactsError(null);
    try {
      const blob = await fetchScanArtifactBlob(scanId, item.path, 'download');
      triggerBlobDownload(blob, item.name);
    } catch (err) {
      setArtifactsError(err instanceof Error ? err.message : 'Failed to download artifact');
    } finally {
      setArtifactBusyPath(null);
    }
  }

  async function handlePreviewArtifact(item: ScanArtifactRecord) {
    if (!scanId) return;
    setArtifactBusyPath(item.path);
    setArtifactsError(null);
    try {
      const raw = await fetchScanArtifactBlob(scanId, item.path, 'preview');
      // Re-wrap with an explicit HTML type; the iframe `sandbox` attribute blocks scripts.
      const blob = new Blob([raw], { type: 'text/html' });
      setArtifactPreview({
        name: item.name,
        path: item.path,
        blob,
        url: URL.createObjectURL(blob),
      });
    } catch (err) {
      setArtifactsError(err instanceof Error ? err.message : 'Failed to preview artifact');
    } finally {
      setArtifactBusyPath(null);
    }
  }

  const isActive =
    scan && (scan.status === 'queued' || scan.status === 'running');

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="text-xs font-medium text-slate-400 hover:text-cyan-300"
            >
              &larr; Dashboard
            </Link>
            {scan && (
              <span
                className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ${statusBadgeClass(
                  scan.status,
                )}`}
              >
                {scan.status}
              </span>
            )}
          </div>
          <h1 className="mt-2 font-mono text-base font-bold text-white [overflow-wrap:anywhere] sm:text-xl">
            {scan ? scan.repoUrl : `Scan ${scanId}`}
          </h1>
          {scan && (
            <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                Branch: <strong className="font-mono text-slate-200">{scan.branch}</strong>
              </span>
              {scan.commitSha && (
                <span>
                  Commit:{' '}
                  <strong className="font-mono text-slate-200">
                    {scan.commitSha.slice(0, 12)}
                  </strong>
                </span>
              )}
              <span>Created: {new Date(scan.createdAt).toLocaleString()}</span>
              {scan.trigger === 'schedule' && <span>เริ่มโดยตารางเวลา</span>}
            </div>
          )}
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-2.5">
          {scan?.defectdojoEngagementUrl && (
            <>
              <a
                href={scan.defectdojoEngagementUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-md bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
              >
                Open DefectDojo {'\u2197'}
              </a>
              <button
                type="button"
                disabled={downloadingReport !== null}
                onClick={() => void handleDownloadEngagementReport('html')}
                className="rounded-md border border-indigo-500/40 bg-indigo-500/15 px-3 py-2 text-xs font-semibold text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-50"
              >
                {downloadingReport === 'html' ? 'Generating HTML...' : 'Report HTML'}
              </button>
              <button
                type="button"
                disabled={downloadingReport !== null}
                onClick={() => void handleDownloadEngagementReport('pdf')}
                className="rounded-md border border-indigo-500/40 bg-indigo-500/15 px-3 py-2 text-xs font-semibold text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-50"
              >
                {downloadingReport === 'pdf' ? 'Generating PDF...' : 'Report PDF'}
              </button>
              <button
                type="button"
                disabled={downloadingReport !== null}
                onClick={() => void handleDownloadEngagementReport('csv')}
                className="rounded-md border border-indigo-500/40 bg-indigo-500/15 px-3 py-2 text-xs font-semibold text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-50"
              >
                {downloadingReport === 'csv' ? 'Generating CSV...' : 'Report CSV'}
              </button>
            </>
          )}

          {scan?.sonarqubeUrl && (
            <a
              href={scan.sonarqubeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-md bg-teal-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-500"
            >
              Open SonarQube {'\u2197'}
            </a>
          )}

          {mayScan && (
          <button
            type="button"
            onClick={() => void handleRetryDojo()}
            disabled={!scan || retryingDojo}
            className="rounded-md border border-slate-700 bg-surface-800 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-surface-700 disabled:opacity-50"
          >
            {retryingDojo ? 'Queueing...' : 'Retry DefectDojo Sync'}
          </button>
          )}

          {mayScan && isActive && (
            <button
              type="button"
              onClick={() => void handleCancel()}
              disabled={cancelling}
              className="rounded-md border border-rose-500/40 bg-rose-950/50 px-3.5 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-900/60 disabled:opacity-50"
            >
              {cancelling ? 'Cancelling...' : 'Cancel Scan'}
            </button>
          )}

          {mayScan && scan && !isActive && (
            <Link
              href={`/scans/new?from=${encodeURIComponent(scan.id)}`}
              className="rounded-md bg-cyan-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-cyan-500"
            >
              สแกนอีกครั้ง
            </Link>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 p-4 text-sm text-rose-200">
          {error}
        </div>
      )}

      {actionMessage && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/30 p-4 text-sm text-emerald-200">
          {actionMessage}
        </div>
      )}

      {scan?.errorMessage && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 p-4 text-xs text-rose-200">
          <div className="font-semibold text-rose-300">Scan Error</div>
          <pre className="mt-1 whitespace-pre-wrap font-mono">{scan.errorMessage}</pre>
        </div>
      )}

      {loading ? (
        <div className="rounded-lg border border-slate-800 bg-surface-900 p-8 text-center text-sm text-slate-400">
          Loading scan details...
        </div>
      ) : (
        <>
          {/* Pipeline Stage / Job Status Diagram */}
          <div className="rounded-lg border border-slate-800 bg-surface-900 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-white">Pipeline Stages &amp; Jobs</h2>
              <span className="text-xs text-slate-400">
                {stageGroups.length} stage(s) · {jobs.length} job(s)
              </span>
            </div>

            {jobs.length === 0 ? (
              <p className="mt-3 text-xs text-slate-400">
                No jobs have started yet. Waiting for worker pickup...
              </p>
            ) : (
              <div className="mt-4 overflow-x-auto pb-2">
                <div className="flex flex-col md:flex-row md:items-start">
                  {stageGroups.map((group, stageIdx) => (
                    <React.Fragment key={group.stage}>
                      <div className="w-full min-w-0 md:w-64 md:shrink-0">
                        <div className="flex items-center justify-between gap-2 rounded-t-md border border-slate-700/80 bg-slate-900/90 px-3 py-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className={`h-2 w-2 shrink-0 rounded-full ${stageDotClass(group.status)}`}
                              aria-hidden="true"
                            />
                            <span
                              className="truncate font-mono text-xs font-semibold text-white"
                              title={group.stage}
                            >
                              {group.stage}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <span className="text-[10px] text-slate-400">
                              {group.completedCount}/{group.totalCount}
                            </span>
                            <span
                              className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium capitalize ${statusBadgeClass(
                                group.status,
                              )}`}
                            >
                              {group.status}
                            </span>
                          </div>
                        </div>

                        <div className="space-y-2 rounded-b-md border-x border-b border-slate-800 bg-surface-950/60 p-2.5">
                          {group.jobs.map((job) => (
                            <div
                              key={job.id}
                              className="rounded-md border border-slate-800 bg-surface-950 p-3"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span
                                  className="min-w-0 truncate font-mono text-xs font-semibold text-white"
                                  title={job.jobName}
                                >
                                  {job.jobName}
                                </span>
                                <span
                                  className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium capitalize ${statusBadgeClass(
                                    job.status,
                                  )}`}
                                >
                                  {job.status}
                                </span>
                              </div>
                              <div className="mt-1.5 space-y-1 text-[11px] text-slate-400">
                                <div className="truncate" title={job.image}>
                                  Image:{' '}
                                  <span className="font-mono text-slate-300">{job.image}</span>
                                </div>
                                {job.exitCode !== null && (
                                  <div>
                                    Exit Code:{' '}
                                    <span
                                      className={`font-mono font-semibold ${
                                        job.exitCode === 0 ? 'text-emerald-400' : 'text-rose-400'
                                      }`}
                                    >
                                      {job.exitCode}
                                    </span>
                                  </div>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>

                      {stageIdx < stageGroups.length - 1 && (
                        <>
                          {/* Desktop horizontal stage connector */}
                          <div
                            className="hidden md:flex md:shrink-0 md:items-center md:self-start md:px-1.5 md:pt-3.5"
                            aria-hidden="true"
                          >
                            <div className="h-0.5 w-5 bg-slate-700" />
                            <svg
                              className="h-3.5 w-3.5 -ml-1 text-slate-500"
                              viewBox="0 0 16 16"
                              fill="currentColor"
                            >
                              <path d="M6.22 3.22a.75.75 0 0 1 1.06 0l4.25 4.25a.75.75 0 0 1 0 1.06l-4.25 4.25a.75.75 0 0 1-1.06-1.06L9.94 8 6.22 4.28a.75.75 0 0 1 0-1.06Z" />
                            </svg>
                          </div>

                          {/* Mobile vertical stage connector */}
                          <div
                            className="flex flex-col items-center py-1 md:hidden"
                            aria-hidden="true"
                          >
                            <div className="h-3 w-0.5 bg-slate-700" />
                            <svg
                              className="h-3.5 w-3.5 -mt-1 text-slate-500"
                              viewBox="0 0 16 16"
                              fill="currentColor"
                            >
                              <path d="M3.22 6.22a.75.75 0 0 1 1.06 0L8 9.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L3.22 7.28a.75.75 0 0 1 0-1.06Z" />
                            </svg>
                          </div>
                        </>
                      )}
                    </React.Fragment>
                  ))}
                </div>
              </div>
            )}
          </div>

          {scan?.eolReportJson && <EolStatusCard report={scan.eolReportJson} />}
          {scan?.readinessReportJson && <ReadinessCard report={scan.readinessReportJson} />}

          {/* Tabs */}
          <div className="border-b border-slate-800">
            <nav className="-mb-px flex gap-6">
              <button
                type="button"
                onClick={() => setActiveTab('logs')}
                className={`border-b-2 pb-3 text-sm font-medium transition-colors ${
                  activeTab === 'logs'
                    ? 'border-cyan-400 text-cyan-300'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                Real-time Logs ({logLines.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('artifacts')}
                className={`border-b-2 pb-3 text-sm font-medium transition-colors ${
                  activeTab === 'artifacts'
                    ? 'border-cyan-400 text-cyan-300'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                Artifacts ({artifacts.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('report')}
                className={`border-b-2 pb-3 text-sm font-medium transition-colors ${
                  activeTab === 'report'
                    ? 'border-cyan-400 text-cyan-300'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                Read-only Report Summary ({findings.length})
              </button>
            </nav>
          </div>

          {/* Tab Content: Real-time SSE Log Viewer */}
          {activeTab === 'logs' && (
            <div className="overflow-hidden rounded-lg border border-slate-800 bg-surface-900">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-surface-800/70 px-4 py-2.5 text-xs">
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-block h-2 w-2 rounded-full ${
                      sseStatus === 'connected'
                        ? 'bg-emerald-400'
                        : sseStatus === 'connecting'
                          ? 'bg-amber-400'
                          : 'bg-slate-500'
                    }`}
                  />
                  <span className="font-medium text-slate-200">
                    SSE Log Stream ({sseStatus})
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <label className="inline-flex items-center gap-1.5 text-slate-300">
                    <input
                      type="checkbox"
                      checked={autoScroll}
                      onChange={(e) => setAutoScroll(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-slate-600 bg-surface-950"
                    />
                    Auto-scroll
                  </label>
                  <button
                    type="button"
                    onClick={() => setLogLines([])}
                    className="rounded border border-slate-700 px-2 py-0.5 text-slate-300 hover:bg-surface-700"
                  >
                    Clear View
                  </button>
                </div>
              </div>

              {/* Job selector bar for saved logs vs live stream */}
              {jobs.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 bg-surface-900/80 px-4 py-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setSelectedJobLog(null)}
                    className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                      selectedJobLog === null
                        ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-500/40'
                        : 'bg-slate-800/70 text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    Live Stream ({logLines.length})
                  </button>
                  {jobs.map((job) => (
                    <button
                      key={job.id}
                      type="button"
                      onClick={() => setSelectedJobLog(job.jobName)}
                      className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors ${
                        selectedJobLog === job.jobName
                          ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-500/40'
                          : 'bg-slate-800/70 text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      <span>{job.jobName}</span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] ${statusBadgeClass(job.status)}`}
                      >
                        {job.status}
                      </span>
                    </button>
                  ))}
                  {selectedJobLog && jobLogTruncated && (
                    <span className="text-[11px] text-amber-300">
                      (แสดงเฉพาะ 512 KB ท้ายสุด)
                    </span>
                  )}
                </div>
              )}

              {/* Plain-text <pre> rendering strictly prevents HTML/XSS injection */}
              <pre
                ref={logContainerRef}
                className="h-[480px] overflow-auto bg-[#070b12] p-4 font-mono text-xs leading-relaxed text-slate-200 whitespace-pre-wrap break-words"
              >
                {selectedJobLog
                  ? selectedJobStatus === 'pending'
                    ? `Job "${selectedJobLog}" ยังอยู่ในคิว (pending) — log จะบันทึกเมื่อ job รันจบ`
                    : selectedJobStatus === 'running'
                      ? `Job "${selectedJobLog}" กำลังรันอยู่ — ดูผลลัพธ์สดได้ที่แท็บ Live Stream ไฟล์ log จะบันทึกเมื่อ job รันจบ`
                      : jobLogLoading
                        ? `Loading saved log for ${selectedJobLog}...`
                        : jobLogContent || `ไม่มี log ที่บันทึกไว้สำหรับ job "${selectedJobLog}"`
                  : logLines.length > 0
                    ? logLines.join('\n')
                    : 'Waiting for log output from scanner worker...'}
              </pre>
            </div>
          )}

          {/* Tab Content: Artifacts (download & sandboxed HTML preview) */}
          {activeTab === 'artifacts' && (
            <div className="overflow-hidden rounded-lg border border-slate-800 bg-surface-900">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-surface-800/70 px-4 py-2.5 text-xs">
                <span className="font-medium text-slate-200">Scan Artifacts</span>
                <span className="text-slate-400">
                  ไฟล์ที่ประกาศใน <code className="font-mono text-slate-300">artifacts: paths:</code>
                </span>
              </div>

              {artifactsError && (
                <div className="m-4 rounded-md border border-rose-500/40 bg-rose-950/30 p-3 text-xs text-rose-200">
                  {artifactsError}
                </div>
              )}

              {artifactsLoading && artifacts.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-400">Loading artifacts...</div>
              ) : artifacts.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-400">
                  {scanStatus === 'running' || scanStatus === 'queued' ? (
                    <>
                      กำลังสแกน — ไฟล์ artifacts จะทยอยปรากฏทันทีเมื่อแต่ละ Job ที่ประกาศ{' '}
                      <code className="font-mono">artifacts: paths:</code> ทำงานเสร็จ
                    </>
                  ) : artifactsRetentionExpired ? (
                    <>
                      ไฟล์ artifacts ของการสแกนนี้ถูกลบตามนโยบายเก็บข้อมูล
                      {artifactsRetentionDays ? ` (เกิน ${artifactsRetentionDays} วัน)` : ''}
                    </>
                  ) : (
                    <>
                      ยังไม่มีไฟล์ artifacts สำหรับการสแกนนี้ (ต้องประกาศ{' '}
                      <code className="font-mono">artifacts: paths:</code> ใน{' '}
                      <code className="font-mono">.gitlab-ci.yml</code>)
                    </>
                  )}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-slate-800 text-left text-xs">
                    <thead className="bg-surface-800/70 uppercase text-slate-400">
                      <tr>
                        <th className="px-4 py-3 font-medium">File</th>
                        <th className="px-4 py-3 font-medium">Type</th>
                        <th className="px-4 py-3 font-medium">Size</th>
                        <th className="px-4 py-3 font-medium">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80">
                      {artifacts.map((item) => {
                        const busy = artifactBusyPath === item.path;
                        return (
                          <tr key={item.path} className="hover:bg-surface-800/40">
                            <td className="px-4 py-3 align-top">
                              <div className="font-mono text-white">{item.name}</div>
                              <div className="mt-0.5 break-all font-mono text-[11px] text-slate-500">
                                {item.path}
                              </div>
                            </td>
                            <td className="px-4 py-3 align-top font-mono text-slate-300">
                              {item.contentType.split(';')[0]}
                            </td>
                            <td className="whitespace-nowrap px-4 py-3 align-top font-mono text-slate-300">
                              {formatBytes(item.sizeBytes)}
                            </td>
                            <td className="px-4 py-3 align-top">
                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  onClick={() => void handleDownloadArtifact(item)}
                                  disabled={busy}
                                  className="rounded-md border border-slate-700 bg-surface-800 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-surface-700 disabled:opacity-50"
                                >
                                  Download
                                </button>
                                {item.previewable && (
                                  <button
                                    type="button"
                                    onClick={() => void handlePreviewArtifact(item)}
                                    disabled={busy}
                                    className="rounded-md bg-cyan-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                                  >
                                    {busy ? 'Loading...' : 'Preview'}
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Tab Content: Read-only Report Summary */}
          {activeTab === 'report' && (
            <div className="space-y-5">
              {/* Severity Cards */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                <div className="rounded-lg border border-rose-500/30 bg-rose-950/20 p-4">
                  <div className="text-xs font-medium uppercase text-rose-300">Critical</div>
                  <div className="mt-1 text-2xl font-bold text-rose-400">
                    {severityCounts.critical}
                  </div>
                </div>
                <div className="rounded-lg border border-orange-500/30 bg-orange-950/20 p-4">
                  <div className="text-xs font-medium uppercase text-orange-300">High</div>
                  <div className="mt-1 text-2xl font-bold text-orange-400">
                    {severityCounts.high}
                  </div>
                </div>
                <div className="rounded-lg border border-amber-500/30 bg-amber-950/20 p-4">
                  <div className="text-xs font-medium uppercase text-amber-300">Medium</div>
                  <div className="mt-1 text-2xl font-bold text-amber-400">
                    {severityCounts.medium}
                  </div>
                </div>
                <div className="rounded-lg border border-sky-500/30 bg-sky-950/20 p-4">
                  <div className="text-xs font-medium uppercase text-sky-300">Low</div>
                  <div className="mt-1 text-2xl font-bold text-sky-400">
                    {severityCounts.low}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-700 bg-surface-900 p-4">
                  <div className="text-xs font-medium uppercase text-slate-400">Info</div>
                  <div className="mt-1 text-2xl font-bold text-slate-200">
                    {severityCounts.info}
                  </div>
                </div>
              </div>

              {(scan?.status === 'completed' || scan?.status === 'failed') && scan.projectId && (
                <ScanComparisonCard
                  comparison={comparison}
                  view={findingView}
                  onViewChange={setFindingView}
                />
              )}

              {/* Filters */}
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-800 bg-surface-900 p-4">
                <input
                  type="text"
                  placeholder="Search title, file path, rule ID..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="min-w-[220px] flex-1 rounded-md border border-slate-700 bg-surface-950 px-3 py-1.5 text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                />
                <select
                  value={severityFilter}
                  onChange={(e) => setSeverityFilter(e.target.value)}
                  className="rounded-md border border-slate-700 bg-surface-950 px-3 py-1.5 text-xs text-white focus:border-cyan-500 focus:outline-none"
                >
                  <option value="all">All Severities</option>
                  <option value="critical">Critical</option>
                  <option value="high">High</option>
                  <option value="medium">Medium</option>
                  <option value="low">Low</option>
                  <option value="info">Info</option>
                </select>
                <select
                  value={toolFilter}
                  onChange={(e) => setToolFilter(e.target.value)}
                  className="rounded-md border border-slate-700 bg-surface-950 px-3 py-1.5 text-xs text-white focus:border-cyan-500 focus:outline-none"
                >
                  <option value="all">All Tools</option>
                  {distinctTools.map((tool) => (
                    <option key={tool} value={tool}>
                      {tool}
                    </option>
                  ))}
                </select>
                {comparison && (
                  <select
                    aria-label="กรองตามผลเทียบกับสแกนก่อนหน้า"
                    value={findingView}
                    onChange={(e) => setFindingView(e.target.value as FindingView)}
                    className="rounded-md border border-slate-700 bg-surface-950 px-3 py-1.5 text-xs text-white focus:border-cyan-500 focus:outline-none"
                  >
                    <option value="all">ทุกสถานะ</option>
                    <option value="new">ใหม่</option>
                    <option value="existing">คงเดิม</option>
                    <option value="fixed">แก้แล้ว</option>
                    {comparison.counts.uncompared > 0 && <option value="uncompared">เทียบไม่ได้</option>}
                  </select>
                )}
              </div>

              {/* Filterable Findings Table */}
              <div className="overflow-hidden rounded-lg border border-slate-800 bg-surface-900">
                {filteredFindings.length === 0 ? (
                  <div className="p-8 text-center text-sm text-slate-400">
                    {findings.length === 0 && findingView !== 'fixed'
                      ? 'No findings recorded for this scan.'
                      : 'No findings match the current filters.'}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="min-w-full divide-y divide-slate-800 text-left text-xs">
                      <thead className="bg-surface-800/70 uppercase text-slate-400">
                        <tr>
                          <th className="px-4 py-3 font-medium">Severity</th>
                          <th className="px-4 py-3 font-medium">Tool</th>
                          <th className="px-4 py-3 font-medium">Title &amp; Rule</th>
                          <th className="px-4 py-3 font-medium">Location</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/80">
                        {filteredFindings.map((finding) => (
                          <tr key={finding.id} className="hover:bg-surface-800/40">
                            <td className="px-4 py-3 align-top">
                              <span
                                className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase ${severityBadgeClass(
                                  finding.severity,
                                )}`}
                              >
                                {finding.severity}
                              </span>
                              {findingView === 'fixed' ? (
                                <div className="mt-1 whitespace-nowrap text-[11px] text-emerald-300">แก้แล้ว</div>
                              ) : (
                                comparison?.statuses[finding.id] === 'new' && (
                                  <div className="mt-1 text-[11px] font-semibold text-rose-300">ใหม่</div>
                                )
                              )}
                            </td>
                            <td className="px-4 py-3 align-top font-mono text-slate-300">
                              {finding.tool}
                            </td>
                            <td className="px-4 py-3 align-top">
                              <div className="font-medium text-white">{finding.title}</div>
                              {finding.ruleId && (
                                <div className="mt-0.5 font-mono text-[11px] text-cyan-400">
                                  {finding.ruleId}
                                </div>
                              )}
                              {finding.description && (
                                <p className="mt-1 max-w-2xl text-[11px] text-slate-400 whitespace-pre-wrap">
                                  {finding.description}
                                </p>
                              )}
                            </td>
                            <td className="px-4 py-3 align-top font-mono text-[11px] text-slate-300">
                              {finding.filePath
                                ? `${finding.filePath}${finding.line ? `:${finding.line}` : ''}`
                                : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {artifactPreview && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-2 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label={`Preview ${artifactPreview.name}`}
          onClick={() => setArtifactPreview(null)}
        >
          <div
            className="flex h-[85vh] w-full max-w-6xl flex-col overflow-hidden rounded-lg border border-slate-700 bg-surface-900 shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="truncate font-mono text-xs text-white" title={artifactPreview.path}>
                  {artifactPreview.name}
                </div>
                <div className="text-[11px] text-amber-300">
                  Sandbox preview: ปิด script และการเข้าถึง session ของ SentinelCI
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => triggerBlobDownload(artifactPreview.blob, artifactPreview.name)}
                  className="rounded-md border border-slate-700 bg-surface-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-surface-700"
                >
                  Download
                </button>
                <button
                  type="button"
                  onClick={() => setArtifactPreview(null)}
                  className="rounded-md bg-slate-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-600"
                >
                  Close
                </button>
              </div>
            </div>
            {/* Empty sandbox attribute = no scripts, no same-origin access, no forms, no top navigation */}
            <iframe
              title={`Preview of ${artifactPreview.name}`}
              src={artifactPreview.url}
              sandbox=""
              className="min-h-0 w-full flex-1 bg-white"
            />
          </div>
        </div>
      )}
    </div>
  );
}
