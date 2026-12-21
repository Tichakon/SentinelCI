'use client';

import React, { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';

interface BranchPickerProps {
  repoUrl: string;
  credentialId?: string | null;
  value: string;
  onChange: (branch: string) => void;
  required?: boolean;
  id?: string;
}

const SELECT_CLASS =
  'w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 font-mono text-sm text-white focus:border-cyan-500 focus:outline-none disabled:opacity-70';

const DEBOUNCE_MS = 300;

/**
 * Only query the API once the URL looks complete, so partial input does not trigger requests.
 */
export function looksLikeGitUrl(url: string): boolean {
  return /^(https:\/\/[^/\s]+\/\S+|ssh:\/\/\S+\/\S+|git@[^:\s]+:\S+)$/.test(url.trim());
}

/**
 * Branch input that lists the repository's remote branches once a URL is entered.
 * Falls back to a free-text input when the list cannot be fetched (e.g. private repo without credential).
 */
export function BranchPicker({
  repoUrl,
  credentialId,
  value,
  onChange,
  required = true,
  id,
}: BranchPickerProps) {
  const [branches, setBranches] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    const url = repoUrl.trim();
    if (!looksLikeGitUrl(url)) {
      setBranches(null);
      setLoading(false);
      setFailed(false);
      return;
    }

    let active = true;
    setLoading(true);
    setFailed(false);

    const timer = setTimeout(async () => {
      try {
        const res = await api.listRemoteBranches(url, credentialId || null);
        if (!active) return;
        setBranches(res.branches);
        // When the form still holds the default 'main' (or empty) but the repo uses
        // another default branch such as 'master', auto-select an actual remote branch
        // instead of prepending a non-existent 'main' option.
        const currentVal = valueRef.current;
        if (
          res.branches.length > 0 &&
          (!currentVal || currentVal === 'main') &&
          !res.branches.includes(currentVal)
        ) {
          const preferred = res.branches.includes('master') ? 'master' : res.branches[0];
          if (preferred) {
            onChangeRef.current(preferred);
          }
        }
      } catch {
        if (!active) return;
        setBranches(null);
        setFailed(true);
      } finally {
        if (active) setLoading(false);
      }
    }, DEBOUNCE_MS);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [repoUrl, credentialId]);

  if (loading) {
    // Show a disabled dropdown while fetching so the field does not visibly switch from input to select.
    return (
      <div className="space-y-1">
        <select id={id} disabled value={value} onChange={() => undefined} className={SELECT_CLASS}>
          <option value={value}>{value || 'กำลังดึงรายการ Branch...'}</option>
        </select>
        <p className="text-[11px] text-slate-500">กำลังดึงรายการ Branch จาก Repository...</p>
      </div>
    );
  }

  if (branches !== null && branches.length > 0) {
    const options = branches.includes(value) || !value ? branches : [value, ...branches];
    return (
      <div className="space-y-1">
        <select
          id={id}
          required={required}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={SELECT_CLASS}
        >
          {!value && <option value="">— เลือก Branch —</option>}
          {options.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <p className="text-[11px] text-slate-500">พบ {branches.length} branch จาก Repository</p>
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <input
        id={id}
        type="text"
        required={required}
        placeholder="main"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={SELECT_CLASS}
      />
      {failed && (
        <p className="text-[11px] text-amber-300/90">
          ดึงรายการ Branch ไม่ได้ (ตรวจสอบ URL หรือ Credential) พิมพ์ชื่อ Branch เองได้เลย
        </p>
      )}
    </div>
  );
}
