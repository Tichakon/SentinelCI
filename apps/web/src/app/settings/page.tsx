'use client';

import { useRouter } from 'next/navigation';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  api,
  ApiError,
  clearAuthToken,
  setAuthToken,
  type AuthUser,
  type CredentialRecord,
  type SystemPolicyRecord,
} from '@/lib/api';
import { timezoneOptions } from '@/lib/schedule-format';
import { safeNextPath } from '@/lib/session';
import { ChangePasswordForm } from '@/components/ChangePasswordForm';
import { CredentialVaultSection } from '@/components/CredentialVaultSection';
import { UserManagementCard } from '@/components/UserManagementCard';

function parseLineList(input: string): string[] {
  return input
    .split(/\r?\n|,/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export default function SettingsPage() {
  const router = useRouter();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authLoading, setAuthLoading] = useState(true);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [registrationOpen, setRegistrationOpen] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);

  const [credentials, setCredentials] = useState<CredentialRecord[]>([]);

  const [policy, setPolicy] = useState<SystemPolicyRecord | null>(null);
  const [imageAllowlistText, setImageAllowlistText] = useState('');
  const [egressAllowlistText, setEgressAllowlistText] = useState('');
  const [cpuLimit, setCpuLimit] = useState('2');
  const [memoryMb, setMemoryMb] = useState('2048');
  const [timeoutSeconds, setTimeoutSeconds] = useState('1800');
  const [maxConcurrentScans, setMaxConcurrentScans] = useState('');
  const [workerLimit, setWorkerLimit] = useState<number | null>(null);
  const [defaultTimezone, setDefaultTimezone] = useState('Asia/Bangkok');
  const zones = useMemo(() => timezoneOptions(defaultTimezone), [defaultTimezone]);

  // External DefectDojo config
  const [dojoEnabled, setDojoEnabled] = useState(false);
  const [dojoUrl, setDojoUrl] = useState('');
  const [dojoProductName, setDojoProductName] = useState('');
  const [dojoCredentialId, setDojoCredentialId] = useState('');
  const [dojoApiTokenInput, setDojoApiTokenInput] = useState('');
  const [savingPolicy, setSavingPolicy] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadWorkspaceSettings = useCallback(async () => {
    setAuthLoading(true);
    setError(null);
    try {
      const meRes = await api.me();
      setUser(meRes.user);

      const credRes = await api.listCredentials();
      setCredentials(credRes.credentials);

      if (meRes.user.role === 'admin') {
        try {
          const policyRes = await api.getPolicy();
          const p = policyRes.policy;
          setPolicy(p);
          setImageAllowlistText((p.imageAllowlist ?? []).join('\n'));
          setEgressAllowlistText((p.egressAllowlist ?? []).join('\n'));
          setCpuLimit(p.resourceLimits?.cpuLimit?.toString() ?? '2');
          setMemoryMb(p.resourceLimits?.memoryMb?.toString() ?? '2048');
          setTimeoutSeconds(p.resourceLimits?.timeoutSeconds?.toString() ?? '1800');
          setMaxConcurrentScans(p.resourceLimits?.maxConcurrentScans?.toString() ?? '');
          setWorkerLimit(policyRes.limits.workerConcurrency);
          setDefaultTimezone(p.defaultTimezone);
          setDojoEnabled(Boolean(p.defectdojoConfig?.enabled));
          setDojoUrl(p.defectdojoConfig?.url ?? '');
          setDojoProductName(p.defectdojoConfig?.productName ?? '');
          const linkedCredId = p.defectdojoConfig?.credentialId ?? '';
          const credStillExists =
            linkedCredId !== '' && credRes.credentials.some((c) => c.id === linkedCredId);
          setDojoCredentialId(credStillExists ? linkedCredId : '');
        } catch (err) {
          if (!(err instanceof ApiError && err.status === 403)) {
            throw err;
          }
        }
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setUser(null);
      } else {
        setError(err instanceof Error ? err.message : 'Failed to load settings');
      }
    } finally {
      setAuthLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadWorkspaceSettings();
  }, [loadWorkspaceSettings]);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('session') === 'expired') {
      setNotice('เซสชันสิ้นสุดแล้ว กรุณาเข้าสู่ระบบอีกครั้ง');
    }
  }, []);

  // The sign-up tab is shown only when the server accepts registrations
  useEffect(() => {
    if (user) return;
    let active = true;
    api
      .getRegistrationStatus()
      .then((res) => {
        if (!active) return;
        setRegistrationOpen(res.registrationOpen);
        if (!res.registrationOpen) setAuthMode('login');
      })
      .catch(() => {
        // Keep the sign-in form only when the status is unknown
      });
    return () => {
      active = false;
    };
  }, [user]);

  async function reloadCredentials() {
    try {
      const res = await api.listCredentials();
      setCredentials(res.credentials);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reload credentials');
    }
  }

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res =
        authMode === 'login'
          ? await api.login(email, password)
          : await api.register(email, password);
      setAuthToken(res.token);
      setUser(res.user);
      setPassword('');
      setNotice(
        authMode === 'register'
          ? `Registered and signed in as ${res.user.email} (${res.user.role}).`
          : `Signed in as ${res.user.email}.`,
      );
      const next = safeNextPath(new URLSearchParams(window.location.search).get('next'));
      if (next) {
        router.push(next);
        return;
      }
      window.history.replaceState(null, '', '/settings');
      await loadWorkspaceSettings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setAuthSubmitting(false);
    }
  }

  function handleSignOut() {
    clearAuthToken();
    setUser(null);
    setCredentials([]);
    setPolicy(null);
    setChangingPassword(false);
    setNotice('Signed out.');
  }

  async function handleSavePolicy(e: React.FormEvent) {
    e.preventDefault();
    setSavingPolicy(true);
    setError(null);
    setNotice(null);
    try {
      let resolvedDojoCredId = dojoCredentialId || undefined;

      // If admin pasted a new DefectDojo API token directly, store it encrypted in Credentials Vault
      if (dojoApiTokenInput.trim()) {
        const created = await api.createCredential({
          name: `DefectDojo API Token (${new Date().toISOString().slice(0, 10)})`,
          type: 'scanner_secret',
          payload: { apiToken: dojoApiTokenInput.trim() },
        });
        resolvedDojoCredId = created.credential.id;
        setCredentials((prev) => [created.credential, ...prev]);
        setDojoCredentialId(created.credential.id);
        setDojoApiTokenInput('');
      }

      const res = await api.updatePolicy({
        imageAllowlist: parseLineList(imageAllowlistText),
        egressAllowlist: parseLineList(egressAllowlistText),
        resourceLimits: {
          cpuLimit: Number(cpuLimit) || undefined,
          memoryMb: Number(memoryMb) || undefined,
          timeoutSeconds: Number(timeoutSeconds) || undefined,
          maxConcurrentScans: Number(maxConcurrentScans) || undefined,
        },
        defectdojoConfig: {
          enabled: dojoEnabled,
          url: dojoUrl.trim() || undefined,
          productName: dojoProductName.trim() || undefined,
          credentialId: resolvedDojoCredId,
        },
        defaultTimezone,
      });
      setPolicy(res.policy);
      setNotice('System security policy & DefectDojo configuration updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save policy');
    } finally {
      setSavingPolicy(false);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-white">Admin Settings</h1>
        <p className="mt-1 text-sm text-slate-400">
          Manage authentication, encrypted credentials vault, container execution policies, and
          external DefectDojo integration.
        </p>
      </div>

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

      {/* Auth Panel */}
      <div className="rounded-lg border border-slate-800 bg-surface-900 p-6">
        {authLoading ? (
          <div className="text-sm text-slate-400">Checking session...</div>
        ) : user ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="text-xs uppercase tracking-wider text-slate-400">Signed In</div>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <span className="break-all font-mono text-sm font-semibold text-white">{user.email}</span>
                  <span className="rounded-full bg-cyan-500/15 px-2 py-0.5 text-[11px] font-semibold uppercase text-cyan-300 ring-1 ring-cyan-500/40">
                    {user.role}
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {!changingPassword && (
                  <button
                    type="button"
                    onClick={() => setChangingPassword(true)}
                    className="rounded-md border border-slate-700 bg-surface-800 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-surface-700"
                  >
                    เปลี่ยนรหัสผ่าน
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="rounded-md border border-slate-700 bg-surface-800 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-surface-700"
                >
                  Sign Out
                </button>
              </div>
            </div>
            {changingPassword && (
              <ChangePasswordForm
                onCancel={() => setChangingPassword(false)}
                onChanged={() => {
                  setChangingPassword(false);
                  setError(null);
                  setNotice('เปลี่ยนรหัสผ่านเรียบร้อยแล้ว');
                }}
              />
            )}
          </>
        ) : (
          <div className="max-w-md space-y-4">
            <div className="flex items-center gap-4 border-b border-slate-800 pb-3">
              <button
                type="button"
                onClick={() => setAuthMode('login')}
                className={`text-sm font-semibold ${
                  authMode === 'login' ? 'text-cyan-300' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Sign In
              </button>
              {registrationOpen && (
                <button
                  type="button"
                  onClick={() => setAuthMode('register')}
                  className={`text-sm font-semibold ${
                    authMode === 'register'
                      ? 'text-cyan-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Register (First user becomes Admin)
                </button>
              )}
            </div>
            {!registrationOpen && (
              <p className="text-xs text-slate-400">
                ยังไม่มีบัญชี? ติดต่อผู้ดูแลระบบเพื่อสร้างบัญชีให้
              </p>
            )}

            <form onSubmit={handleAuthSubmit} className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">Email</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="admin@example.com"
                  className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Password {authMode === 'register' && '(min 8 chars)'}
                </label>
                <input
                  type="password"
                  required
                  minLength={authMode === 'register' ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={authSubmitting}
                className="rounded-md bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
              >
                {authSubmitting
                  ? 'Please wait...'
                  : authMode === 'login'
                    ? 'Sign In'
                    : 'Create Account'}
              </button>
            </form>
          </div>
        )}
      </div>

      {user && (
        <>
          {user.role === 'admin' && (
            <UserManagementCard
              currentUserId={user.id}
              onNotice={(msg) => {
                setError(null);
                setNotice(msg);
              }}
              onUserDeleted={() => void reloadCredentials()}
            />
          )}

          {/* Credentials Vault */}
          <CredentialVaultSection
            isAdmin={user.role === 'admin'}
            currentUserId={user.id}
            credentials={credentials}
            onCredentialsChange={setCredentials}
            onDeletedCredential={(id) => {
              if (dojoCredentialId === id) {
                setDojoCredentialId('');
              }
              setPolicy((prev) => {
                if (!prev || prev.defectdojoConfig?.credentialId !== id) return prev;
                const { credentialId: _removed, ...restDojo } = prev.defectdojoConfig;
                return { ...prev, defectdojoConfig: restDojo };
              });
            }}
            onNotice={(msg) => {
              setError(null);
              setNotice(msg);
            }}
            onError={(msg) => {
              setNotice(null);
              setError(msg);
            }}
          />

          {/* Admin System Policy & DefectDojo Config */}
          {user.role !== 'admin' ? (
            <div className="rounded-lg border border-slate-800 bg-surface-900 p-5 text-xs text-slate-400">
              System policies, allowlists, resource limits, and DefectDojo configuration require an{' '}
              <strong className="text-slate-200">admin</strong> account.
            </div>
          ) : (
            <form
              onSubmit={handleSavePolicy}
              className="rounded-lg border border-slate-800 bg-surface-900 p-6 space-y-6"
            >
              <div>
                <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300">
                  Security Policy &amp; Execution Limits
                </h2>
                {policy?.updatedAt && (
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    Last updated: {new Date(policy.updatedAt).toLocaleString()}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-300">
                    Image Allowlist (one prefix/image per line)
                  </label>
                  <textarea
                    rows={5}
                    value={imageAllowlistText}
                    onChange={(e) => setImageAllowlistText(e.target.value)}
                    placeholder={'returntocorp/semgrep\naquasec/trivy\nzricethezav/gitleaks'}
                    className="w-full rounded-md border border-slate-700 bg-surface-950 p-3 font-mono text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-300">
                    Egress Allowlist (one domain per line)
                  </label>
                  <textarea
                    rows={5}
                    value={egressAllowlistText}
                    onChange={(e) => setEgressAllowlistText(e.target.value)}
                    placeholder={'.semgrep.dev\nregistry.npmjs.org\ngithub.com'}
                    className="w-full rounded-md border border-slate-700 bg-surface-950 p-3 font-mono text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                  />
                  <p className="mt-1.5 text-[11px] text-slate-400">
                    Changes sync automatically to <code className="text-slate-300">egress-proxy</code>{' '}
                    (Squid) within ~3–5 seconds after saving — no container restart required. Leave
                    empty to use default scanner registries. IP addresses and bare wildcards are
                    blocked.
                  </p>
                </div>
              </div>

              {/* Resource Limits */}
              <div>
                <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Container Resource Limits
                </h3>
                <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
                  <div>
                    <label className="mb-1 block text-xs text-slate-300">CPU Limit (cores)</label>
                    <input
                      type="number"
                      step="0.5"
                      min="0.5"
                      value={cpuLimit}
                      onChange={(e) => setCpuLimit(e.target.value)}
                      className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-1.5 font-mono text-xs text-white focus:border-cyan-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-slate-300">Memory (MB)</label>
                    <input
                      type="number"
                      min="128"
                      value={memoryMb}
                      onChange={(e) => setMemoryMb(e.target.value)}
                      className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-1.5 font-mono text-xs text-white focus:border-cyan-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-slate-300">Timeout (seconds)</label>
                    <input
                      type="number"
                      min="60"
                      value={timeoutSeconds}
                      onChange={(e) => setTimeoutSeconds(e.target.value)}
                      className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-1.5 font-mono text-xs text-white focus:border-cyan-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="max-concurrent" className="mb-1 block text-xs text-slate-300">
                      Max Concurrent
                    </label>
                    <input
                      id="max-concurrent"
                      type="number"
                      min="1"
                      placeholder={workerLimit?.toString()}
                      value={maxConcurrentScans}
                      onChange={(e) => setMaxConcurrentScans(e.target.value)}
                      className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-1.5 font-mono text-xs text-white focus:border-cyan-500 focus:outline-none"
                    />
                  </div>
                </div>
                <p className="mt-2 text-[11px] text-slate-400">
                  Max Concurrent คือจำนวนสแกนที่รันพร้อมกันทั้งระบบ มีผลภายในไม่กี่วินาทีและไม่กระทบสแกนที่กำลังรัน ถ้าคิวเต็มอยู่ การเพิ่มค่าจะมีผลเมื่อมีสแกนจบหนึ่งงาน
                  {workerLimit !== null && ` เครื่องนี้รองรับสูงสุด ${workerLimit} (WORKER_CONCURRENCY)`}
                </p>
                {workerLimit !== null && Number(maxConcurrentScans) > workerLimit && (
                  <p className="mt-1 text-[11px] text-amber-200">
                    ค่านี้เกินที่เครื่องรองรับ ระบบจะใช้ {workerLimit}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="default-timezone" className="mb-1 block text-xs text-slate-300">
                  เขตเวลาเริ่มต้นของการตั้งเวลาสแกน
                </label>
                <select
                  id="default-timezone"
                  value={defaultTimezone}
                  onChange={(e) => setDefaultTimezone(e.target.value)}
                  className="w-full max-w-xs rounded-md border border-slate-700 bg-surface-950 px-3 py-1.5 text-xs text-white focus:border-cyan-500 focus:outline-none"
                >
                  {zones.map((z) => (
                    <option key={z} value={z}>
                      {z}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[11px] text-slate-400">
                  ใช้กับตารางเวลาที่สร้างใหม่ ตารางที่มีอยู่แล้วไม่เปลี่ยน
                </p>
              </div>

              {/* External DefectDojo Config */}
              <div className="border-t border-slate-800 pt-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                      External DefectDojo Integration
                    </h3>
                    <p className="mt-0.5 text-xs text-slate-400">
                      Automatically push normalized SARIF/JSON security reports to DefectDojo.
                    </p>
                  </div>
                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-200">
                    <input
                      type="checkbox"
                      checked={dojoEnabled}
                      onChange={(e) => setDojoEnabled(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-600 bg-surface-950 text-cyan-500"
                    />
                    Enable DefectDojo Sync
                  </label>
                </div>

                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs text-slate-300">DefectDojo URL</label>
                    <input
                      type="url"
                      placeholder="https://defectdojo.example.com"
                      value={dojoUrl}
                      onChange={(e) => setDojoUrl(e.target.value)}
                      className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 font-mono text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-xs text-slate-300">
                      Default Product Name
                    </label>
                    <input
                      type="text"
                      placeholder="SentinelCI Security Scans"
                      value={dojoProductName}
                      onChange={(e) => setDojoProductName(e.target.value)}
                      className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-xs text-slate-300">
                      Linked API Token Credential
                    </label>
                    <select
                      value={dojoCredentialId}
                      onChange={(e) => setDojoCredentialId(e.target.value)}
                      className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none"
                    >
                      <option value="">Select stored credential...</option>
                      {credentials.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({c.type})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs text-slate-300">
                      Or Set New DefectDojo API Token
                    </label>
                    <input
                      type="password"
                      placeholder="Paste new API v2 token (stored encrypted)"
                      value={dojoApiTokenInput}
                      onChange={(e) => setDojoApiTokenInput(e.target.value)}
                      className="w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 font-mono text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingPolicy}
                  className="rounded-md bg-cyan-600 px-5 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                >
                  {savingPolicy ? 'Saving Policy...' : 'Save Policy & DefectDojo Config'}
                </button>
              </div>
            </form>
          )}
        </>
      )}
    </div>
  );
}
