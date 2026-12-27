'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import React, { useEffect, useMemo, useState } from 'react';
import {
  api,
  ApiError,
  type CredentialRecord,
  type ProjectRecord,
  type TemplateRecord,
  type TemplateValidationResponse,
} from '@/lib/api';
import { canScan } from '@/lib/project-roles';
import { YamlEditor } from '@/components/YamlEditor';
import { BranchPicker } from '@/components/BranchPicker';
import {
  IgnorePathsField,
  ignorePathsToText,
  parseIgnorePathsText,
} from '@/components/IgnorePathsField';

const DEFAULT_OVERRIDE_YAML = `stages:
  - test

semgrep-sast:
  stage: test
  image: returntocorp/semgrep:latest
  script:
    - semgrep --config=auto --json -o semgrep.json .
`;

export default function NewScanPage() {
  const router = useRouter();

  const [projectId, setProjectId] = useState<string | null>(null);
  const [foreignYaml, setForeignYaml] = useState(false);
  const [projectSecretNames, setProjectSecretNames] = useState<string[] | null>(null);
  const [repoUrl, setRepoUrl] = useState('');
  const [branch, setBranch] = useState('main');
  const [credentialId, setCredentialId] = useState('');
  const [ignorePathsText, setIgnorePathsText] = useState('');
  const [prefilledHadIgnorePaths, setPrefilledHadIgnorePaths] = useState(false);
  const [ignorePathsDirty, setIgnorePathsDirty] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [useYamlOverride, setUseYamlOverride] = useState(false);
  const [yamlOverride, setYamlOverride] = useState(DEFAULT_OVERRIDE_YAML);

  const [credentials, setCredentials] = useState<CredentialRecord[]>([]);
  const [templates, setTemplates] = useState<TemplateRecord[]>([]);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [loadingMeta, setLoadingMeta] = useState(true);
  const [unauthorized, setUnauthorized] = useState(false);

  const [validation, setValidation] = useState<TemplateValidationResponse | null>(null);
  const [validating, setValidating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [prefillNotice, setPrefillNotice] = useState<string | null>(null);

  useEffect(() => {
    setProjectSecretNames(null);
    if (!projectId) return;
    let active = true;
    api
      .listProjectSecrets(projectId)
      .then((res) => {
        if (active) setProjectSecretNames(res.secrets.filter((s) => s.selected).map((s) => s.name));
      })
      .catch(() => undefined); // Only a hint: the scan itself does not depend on it
    return () => {
      active = false;
    };
  }, [projectId]);

  useEffect(() => {
    let active = true;
    async function loadData() {
      setLoadingMeta(true);
      try {
        const [credRes, tmplRes, projRes] = await Promise.all([
          api.listCredentials(),
          api.listTemplates(),
          api.listProjects().catch(() => ({ projects: [] as ProjectRecord[] })),
        ]);
        if (!active) return;
        setCredentials(credRes.credentials);
        setTemplates(tmplRes.templates);
        setProjects(projRes.projects.filter((p) => canScan(p.role)));

        const searchParams = new URLSearchParams(window.location.search);
        const fromScanId = searchParams.get('from');
        const fromProjectId = searchParams.get('projectId');
        const fromTemplateId = searchParams.get('templateId');

        if (fromProjectId) {
          try {
            const { project } = await api.getProject(fromProjectId);
            if (!active) return;
            if (!canScan(project.role)) {
              setError(`คุณมีสิทธิ์ดูโปรเจกต์ "${project.name}" อย่างเดียว ให้เจ้าของเพิ่มสิทธิ์เป็นผู้แก้ไขก่อนสั่งสแกน`);
              return;
            }
            setProjectId(project.id);
            setRepoUrl(project.repoUrl);
            setBranch(project.defaultBranch || 'main');
            setIgnorePathsText(ignorePathsToText(project.ignorePaths));
            setPrefilledHadIgnorePaths((project.ignorePaths?.length ?? 0) > 0);
            setIgnorePathsDirty(false);
            if (
              project.defaultCredentialId &&
              credRes.credentials.some((c) => c.id === project.defaultCredentialId)
            ) {
              setCredentialId(project.defaultCredentialId);
            }
            if (
              project.defaultTemplateId &&
              tmplRes.templates.some((t) => t.id === project.defaultTemplateId)
            ) {
              setSelectedTemplateId(project.defaultTemplateId);
            }
            setPrefillNotice(
              `กรอกค่าเริ่มต้นจากโปรเจกต์ "${project.name}" ให้แล้ว ตรวจสอบก่อนกด Start Scan`,
            );
          } catch (err) {
            if (!active) return;
            setError(err instanceof Error ? err.message : 'ไม่สามารถโหลดข้อมูลโปรเจกต์ได้');
          }
        } else if (fromScanId) {
          try {
            const prev = await api.getScan(fromScanId);
            if (!active) return;
            const { scan: prevScan } = prev;
            setRepoUrl(prevScan.repoUrl);
            if (projRes.projects.some((p) => p.id === prevScan.projectId && canScan(p.role))) {
              setProjectId(prevScan.projectId ?? null);
            }
            setBranch(prevScan.branch);
            setIgnorePathsText(ignorePathsToText(prevScan.ignorePaths));
            setPrefilledHadIgnorePaths((prevScan.ignorePaths?.length ?? 0) > 0);
            setIgnorePathsDirty(false);
            if (
              prevScan.credentialId &&
              credRes.credentials.some((c) => c.id === prevScan.credentialId)
            ) {
              setCredentialId(prevScan.credentialId);
            }
            if (
              prevScan.templateId &&
              tmplRes.templates.some((t) => t.id === prevScan.templateId)
            ) {
              setSelectedTemplateId(prevScan.templateId);
            }
            if (prevScan.yamlOverride) {
              setYamlOverride(prevScan.yamlOverride);
              setUseYamlOverride(true);
              setForeignYaml(!prev.viewer.startedByViewer);
            }
            setPrefillNotice(
              'กรอก Repo, Branch, Credential และ Pipeline จากการสแกนเดิมให้แล้ว ตรวจสอบก่อนกด Start Scan',
            );
          } catch (err) {
            if (!active) return;
            setError(err instanceof Error ? err.message : 'ไม่สามารถโหลดข้อมูลการสแกนเดิมได้');
          }
        } else if (fromTemplateId) {
          const matched = tmplRes.templates.find((t) => t.id === fromTemplateId);
          if (matched) {
            setSelectedTemplateId(matched.id);
            setPrefillNotice(
              `เลือก Pipeline Template "${matched.name}" ให้แล้ว กรอก Git Repository URL เพื่อเริ่มสแกน`,
            );
          }
        }
      } catch (err) {
        if (!active) return;
        if (err instanceof ApiError && err.status === 401) {
          setUnauthorized(true);
        } else {
          setError(err instanceof Error ? err.message : 'Failed to load templates or credentials');
        }
      } finally {
        if (active) setLoadingMeta(false);
      }
    }
    void loadData();
    return () => {
      active = false;
    };
  }, []);

  const templatesByFolder = useMemo(() => {
    const groups = new Map<string, TemplateRecord[]>();
    for (const tmpl of templates) {
      const folder = tmpl.folderPath || '/';
      const existing = groups.get(folder) ?? [];
      existing.push(tmpl);
      groups.set(folder, existing);
    }
    return Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [templates]);

  const selectedTemplate = useMemo(
    () => templates.find((t) => t.id === selectedTemplateId) ?? null,
    [templates, selectedTemplateId],
  );

  const activeYamlForPreview = useYamlOverride
    ? yamlOverride
    : (selectedTemplate?.yamlContent ?? '');

  const defaultCredentialId = projects.find((p) => p.id === projectId)?.defaultCredentialId;
  const defaultCredentialMissing =
    !credentialId && !!defaultCredentialId && !credentials.some((c) => c.id === defaultCredentialId);

  function handleProjectSelect(nextId: string) {
    setValidation(null);
    if (!nextId) {
      setProjectId(null);
      return;
    }
    const project = projects.find((p) => p.id === nextId);
    if (!project) return;
    setProjectId(project.id);
    setRepoUrl(project.repoUrl);
    setBranch(project.defaultBranch || 'main');
    setIgnorePathsText(ignorePathsToText(project.ignorePaths));
    setPrefilledHadIgnorePaths((project.ignorePaths?.length ?? 0) > 0);
    setIgnorePathsDirty(false);
    setCredentialId(
      project.defaultCredentialId &&
        credentials.some((c) => c.id === project.defaultCredentialId)
        ? project.defaultCredentialId
        : '',
    );
    setSelectedTemplateId(
      project.defaultTemplateId && templates.some((t) => t.id === project.defaultTemplateId)
        ? project.defaultTemplateId
        : '',
    );
    setPrefillNotice(`กรอกค่าเริ่มต้นจากโปรเจกต์ "${project.name}" ให้แล้ว ตรวจสอบก่อนกด Start Scan`);
  }

  async function handleValidatePreview() {
    if (!activeYamlForPreview.trim()) {
      setValidation({
        valid: false,
        error: 'Select a template or enable YAML override before validating.',
      });
      return;
    }
    setValidating(true);
    setError(null);
    try {
      const result = await api.validateTemplate(activeYamlForPreview);
      setValidation(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Validation failed');
    } finally {
      setValidating(false);
    }
  }

  async function handleStartScan(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!repoUrl.trim()) {
      setError('Repository Git URL is required.');
      return;
    }
    if (useYamlOverride && !yamlOverride.trim()) {
      setError('กรอก YAML Override หรือปิดตัวเลือกนี้เพื่อใช้ Template');
      return;
    }

    setSubmitting(true);
    try {
      const parsedIgnorePaths = parseIgnorePathsText(ignorePathsText);
      const ignorePathsPayload =
        parsedIgnorePaths.length > 0
          ? parsedIgnorePaths
          : prefilledHadIgnorePaths && ignorePathsDirty
            ? []
            : undefined;

      const res = await api.createScan({
        projectId,
        repoUrl: repoUrl.trim(),
        branch: branch.trim() || 'main',
        templateId: selectedTemplateId || null,
        ...(useYamlOverride ? { yamlOverride } : {}),
        credentialId: credentialId || null,
        ...(ignorePathsPayload !== undefined ? { ignorePaths: ignorePathsPayload } : {}),
      });

      router.push(`/scans/${res.scan.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start scan');
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">Launch New Security Scan</h1>
          <p className="mt-1 text-sm text-slate-400">
            Configure target repository, select a GitLab CI security template or provide a custom
            YAML override, and validate against security policies.
          </p>
        </div>
        <Link
          href="/"
          className="rounded-md border border-slate-700 bg-surface-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-surface-700"
        >
          Back to Dashboard
        </Link>
      </div>

      {unauthorized && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 p-4 text-sm text-amber-200">
          Please{' '}
          <Link href="/settings" className="font-semibold underline">
            sign in via Settings
          </Link>{' '}
          before launching a scan.
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 p-4 text-sm text-rose-200">
          {error}
        </div>
      )}

      {prefillNotice && (
        <div className="rounded-lg border border-cyan-500/40 bg-cyan-950/30 p-4 text-sm text-cyan-200">
          {prefillNotice}
        </div>
      )}

      {foreignYaml && useYamlOverride && (
        <div
          role="alert"
          className="rounded-lg border border-amber-500/40 bg-amber-950/30 p-4 text-sm text-amber-200"
        >
          YAML Override นี้มาจากสแกนของผู้ใช้อื่น ถ้ากดสแกน คำสั่งในนี้จะรันด้วย Secret และ Credential ของคุณ
          ตรวจคำสั่งทั้งหมดก่อนกด Start Scan
        </div>
      )}

      <form onSubmit={handleStartScan} className="space-y-6">
        <div className="rounded-lg border border-slate-800 bg-surface-900 p-6 space-y-5">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300">
            Target Repository
          </h2>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              โปรเจกต์ (ไม่บังคับ — เลือกเพื่อกรอกค่าเริ่มต้นให้อัตโนมัติ)
            </label>
            <select
              value={projectId ?? ''}
              onChange={(e) => handleProjectSelect(e.target.value)}
              disabled={loadingMeta}
              className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
            >
              <option value="">— ไม่เลือก (ระบบจับคู่ตาม URL ให้เอง) —</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.repoUrl})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="md:col-span-2">
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                Git Repository URL <span className="text-rose-400">*</span>
              </label>
              <input
                type="url"
                required
                placeholder="https://gitlab.example.com/group/project.git"
                value={repoUrl}
                onChange={(e) => {
                  setRepoUrl(e.target.value);
                  // Editing the URL by hand detaches the selected project; the server re-matches by URL
                  setProjectId(null);
                  setPrefillNotice(null);
                }}
                className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 font-mono text-sm text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
              />
              {!projectId && repoUrl.trim() && (
                <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">
                  ถ้า URL นี้ตรงกับโปรเจกต์ที่มีอยู่ ระบบจะผูกการสแกนกับโปรเจกต์นั้นให้อัตโนมัติ
                  มิฉะนั้นระบบจะสร้างโปรเจกต์ใหม่จาก URL นี้ตอนกด Start Scan
                </p>
              )}
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">Branch</label>
              <BranchPicker
                repoUrl={repoUrl}
                credentialId={credentialId}
                value={branch}
                onChange={setBranch}
              />
            </div>
          </div>

          <IgnorePathsField
            value={ignorePathsText}
            onChange={(next) => {
              setIgnorePathsText(next);
              setIgnorePathsDirty(true);
            }}
          />

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                Git Credential (Optional)
              </label>
              <select
                value={credentialId}
                onChange={(e) => setCredentialId(e.target.value)}
                disabled={loadingMeta}
                className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
              >
                <option value="">Public repository (no credential)</option>
                {credentials
                  .filter((cred) => cred.type !== 'scanner_secret' || cred.id === credentialId)
                  .map((cred) => (
                    <option key={cred.id} value={cred.id}>
                      {cred.name} ({cred.type})
                    </option>
                  ))}
              </select>
              {defaultCredentialMissing && (
                <p className="mt-1.5 text-xs text-amber-200">
                  Credential เริ่มต้นของโปรเจกต์เป็นของสมาชิกคนอื่น ถ้าเป็น Private Repo ให้เลือก Credential ของคุณเอง
                </p>
              )}
              <p className="mt-1.5 break-words text-[11px] leading-relaxed text-slate-400">
                {projectId ? (
                  projectSecretNames && (
                    <>
                      Scanner Secret:{' '}
                      {projectSecretNames.length > 0 ? projectSecretNames.join(', ') : 'ยังไม่ได้เลือก'}{' '}
                      <Link
                        href={`/projects/${projectId}`}
                        className="text-cyan-400 underline hover:text-cyan-300"
                      >
                        เปลี่ยน
                      </Link>
                    </>
                  )
                ) : (
                  'Scanner Secret (เช่น SONAR_TOKEN) เลือกได้ในหน้าโปรเจกต์ โปรเจกต์ใหม่จะยังไม่มี'
                )}
              </p>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                Security Template (Grouped by Folder)
              </label>
              <select
                value={selectedTemplateId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setSelectedTemplateId(nextId);
                  setValidation(null);
                  const found = templates.find((t) => t.id === nextId);
                  if (found && useYamlOverride) {
                    setYamlOverride(found.yamlContent);
                  }
                }}
                disabled={loadingMeta}
                className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
              >
                <option value="">Use repository .gitlab-ci.yml (or YAML override)</option>
                {templatesByFolder.map(([folder, items]) => (
                  <optgroup key={folder} label={folder}>
                    {items.map((tmpl) => (
                      <option key={tmpl.id} value={tmpl.id}>
                        {tmpl.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Optional YAML Override */}
        <div className="rounded-lg border border-slate-800 bg-surface-900 p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300">
                Pipeline YAML &amp; Override
              </h2>
              <p className="mt-0.5 text-xs text-slate-400">
                Inspect the selected template or toggle override mode to customize stages and
                scanner jobs for this scan.
              </p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-200">
              <input
                type="checkbox"
                checked={useYamlOverride}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setUseYamlOverride(checked);
                  setValidation(null);
                  if (checked && selectedTemplate) {
                    setYamlOverride(selectedTemplate.yamlContent);
                  }
                }}
                className="h-4 w-4 rounded border-slate-600 bg-surface-950 text-cyan-500 focus:ring-cyan-500"
              />
              Enable YAML Override
            </label>
          </div>

          {useYamlOverride ? (
            <YamlEditor
              value={yamlOverride}
              onChange={(val) => {
                setYamlOverride(val);
                setValidation(null);
              }}
              validation={validation}
              isValidating={validating}
              height="360px"
            />
          ) : selectedTemplate ? (
            <YamlEditor
              value={selectedTemplate.yamlContent}
              readOnly
              validation={validation}
              isValidating={validating}
              height="300px"
            />
          ) : (
            <div className="rounded-md border border-dashed border-slate-700 bg-surface-950/60 p-6 text-center text-xs text-slate-400">
              No template selected. The scanner will use the repository&apos;s{' '}
              <code className="text-slate-200">.gitlab-ci.yml</code>, or enable{' '}
              <strong className="text-slate-200">YAML Override</strong> above.
            </div>
          )}

          {/* Parsed Pipeline Preview */}
          {validation?.pipeline && (
            <div className="rounded-md border border-slate-700 bg-surface-950 p-4 text-xs">
              <div className="font-semibold text-slate-200">Pipeline Execution Preview</div>
              <div className="mt-2 flex flex-wrap gap-2">
                {validation.pipeline.stages.map((stage) => (
                  <span
                    key={stage}
                    className="rounded bg-cyan-500/15 px-2 py-0.5 font-mono text-cyan-300 ring-1 ring-cyan-500/30"
                  >
                    stage: {stage}
                  </span>
                ))}
              </div>
              {validation.pipeline.jobs.length > 0 && (
                <div className="mt-3 overflow-x-auto">
                  <table className="min-w-full divide-y divide-slate-800 text-left">
                    <thead className="text-[11px] uppercase text-slate-400">
                      <tr>
                        <th className="py-1.5 pr-4">Job</th>
                        <th className="py-1.5 pr-4">Stage</th>
                        <th className="py-1.5">Image</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70 font-mono text-slate-300">
                      {validation.pipeline.jobs.map((job) => (
                        <tr key={job.name}>
                          <td className="py-1.5 pr-4 text-white">{job.name}</td>
                          <td className="py-1.5 pr-4">{job.stage}</td>
                          <td className="py-1.5 text-slate-400">{job.image ?? '(default)'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-3">
          <button
            type="button"
            onClick={() => void handleValidatePreview()}
            disabled={validating || !activeYamlForPreview.trim()}
            className="rounded-md border border-slate-600 bg-surface-800 px-4 py-2 text-sm font-medium text-slate-100 hover:bg-surface-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {validating ? 'Validating...' : 'Validate & Preview'}
          </button>

          <button
            type="submit"
            disabled={submitting || unauthorized}
            className="rounded-md bg-cyan-600 px-5 py-2 text-sm font-semibold text-white hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting ? 'Starting Scan...' : 'Start Scan'}
          </button>
        </div>
      </form>
    </div>
  );
}
