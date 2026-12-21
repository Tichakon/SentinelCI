'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';
import {
  buildBranchOptions,
  filterBranches,
  pickPreferredBranch,
} from '@/lib/branch-filter';

interface BranchPickerProps {
  repoUrl: string;
  credentialId?: string | null;
  value: string;
  onChange: (branch: string) => void;
  required?: boolean;
  id?: string;
}

const INPUT_CLASS =
  'w-full rounded-md border border-slate-700 bg-surface-950 px-3 py-2 font-mono text-sm text-white focus:border-cyan-500 focus:outline-none disabled:opacity-70';

const DEBOUNCE_MS = 300;

/**
 * Only query the API once the URL looks complete, so partial input does not trigger requests.
 */
export function looksLikeGitUrl(url: string): boolean {
  return /^(https:\/\/[^/\s]+\/\S+|ssh:\/\/\S+\/\S+|git@[^:\s]+:\S+)$/.test(url.trim());
}

/**
 * Branch input that lists the repository's remote branches once a URL is entered,
 * with a searchable dropdown for repositories that have many branches.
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

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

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
      setOpen(false);
      setQuery('');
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
        const preferred = pickPreferredBranch(res.branches, valueRef.current);
        if (preferred) {
          onChangeRef.current(preferred);
        }
      } catch {
        if (!active) return;
        setBranches(null);
        setFailed(true);
        setOpen(false);
      } finally {
        if (active) setLoading(false);
      }
    }, DEBOUNCE_MS);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [repoUrl, credentialId]);

  const options = useMemo(
    () => (branches ? buildBranchOptions(branches, value) : []),
    [branches, value],
  );

  const filtered = useMemo(() => filterBranches(options, query), [options, query]);

  // Reset highlighted index when filtered list changes or dropdown opens
  useEffect(() => {
    if (!open) return;
    const selectedIdx = filtered.indexOf(value);
    setHighlightedIndex(selectedIdx >= 0 ? selectedIdx : 0);
  }, [open, filtered, value]);

  // Focus search input when opening dropdown
  useEffect(() => {
    if (open) {
      searchInputRef.current?.focus();
    }
  }, [open]);

  // Scroll highlighted option into view
  useEffect(() => {
    if (!open || !listRef.current) return;
    const item = listRef.current.children[highlightedIndex] as HTMLElement | undefined;
    item?.scrollIntoView({ block: 'nearest' });
  }, [open, highlightedIndex]);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const handleMouseDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    return () => document.removeEventListener('mousedown', handleMouseDown);
  }, [open]);

  const closeDropdown = (restoreFocus = false) => {
    setOpen(false);
    setQuery('');
    if (restoreFocus) {
      triggerRef.current?.focus();
    }
  };

  const selectBranch = (name: string) => {
    onChange(name);
    closeDropdown(true);
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (!open) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        setOpen(true);
      }
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      closeDropdown(true);
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (filtered.length > 0) {
        setHighlightedIndex((prev) => (prev + 1) % filtered.length);
      }
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (filtered.length > 0) {
        setHighlightedIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
      }
      return;
    }

    if (event.key === 'Enter') {
      event.preventDefault();
      const target = filtered[highlightedIndex];
      if (target) {
        selectBranch(target);
      }
    }
  };

  if (loading) {
    return (
      <div className="space-y-1">
        <select id={id} disabled value={value} onChange={() => undefined} className={INPUT_CLASS}>
          <option value={value}>{value || 'กำลังดึงรายการ Branch...'}</option>
        </select>
        <p className="text-[11px] text-slate-500">กำลังดึงรายการ Branch จาก Repository...</p>
      </div>
    );
  }

  if (branches !== null && branches.length > 0) {
    const listboxId = id ? `${id}-listbox` : 'branch-picker-listbox';
    const hasQuery = query.trim().length > 0;

    return (
      <div ref={containerRef} className="relative space-y-1">
        {required && (
          <input
            type="text"
            tabIndex={-1}
            aria-hidden="true"
            required
            readOnly
            value={value}
            className="pointer-events-none absolute inset-x-0 bottom-0 h-0 opacity-0"
          />
        )}

        <button
          ref={triggerRef}
          id={id}
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-controls={listboxId}
          onClick={() => (open ? closeDropdown(false) : setOpen(true))}
          onKeyDown={handleKeyDown}
          className={`${INPUT_CLASS} flex items-center justify-between gap-2 text-left`}
        >
          <span className={`min-w-0 truncate ${value ? 'text-white' : 'text-slate-400'}`}>
            {value || '— เลือก Branch —'}
          </span>
          <svg
            className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`}
            viewBox="0 0 20 20"
            fill="currentColor"
            aria-hidden="true"
          >
            <path
              fillRule="evenodd"
              d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
              clipRule="evenodd"
            />
          </svg>
        </button>

        {open && (
          <div className="absolute left-0 right-0 z-30 mt-1 overflow-hidden rounded-md border border-slate-700 bg-surface-900 shadow-xl">
            <div className="flex items-center gap-1.5 border-b border-slate-800 px-2.5 py-2">
              <svg
                className="h-4 w-4 shrink-0 text-slate-400"
                viewBox="0 0 20 20"
                fill="currentColor"
                aria-hidden="true"
              >
                <path
                  fillRule="evenodd"
                  d="M9 3.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM2 9a7 7 0 1112.452 4.391l3.328 3.329a.75.75 0 11-1.06 1.06l-3.329-3.328A7 7 0 012 9z"
                  clipRule="evenodd"
                />
              </svg>
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="ค้นหา Branch..."
                aria-label="ค้นหา Branch"
                className="min-w-0 flex-1 bg-transparent font-mono text-xs text-white placeholder-slate-500 focus:outline-none"
              />
              {hasQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    searchInputRef.current?.focus();
                  }}
                  aria-label="ล้างคำค้นหา"
                  className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-white"
                >
                  ล้าง
                </button>
              )}
            </div>

            {filtered.length === 0 ? (
              <div className="px-3 py-4 text-center text-xs text-slate-400">
                ไม่พบ Branch ที่ตรงกับ &ldquo;{query.trim()}&rdquo;
              </div>
            ) : (
              <ul
                ref={listRef}
                id={listboxId}
                role="listbox"
                className="max-h-60 overflow-y-auto py-1"
              >
                {filtered.map((name, idx) => {
                  const isSelected = name === value;
                  const isHighlighted = idx === highlightedIndex;
                  return (
                    <li key={name} role="option" aria-selected={isSelected}>
                      <button
                        type="button"
                        onMouseEnter={() => setHighlightedIndex(idx)}
                        onClick={() => selectBranch(name)}
                        className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left font-mono text-xs transition-colors ${
                          isHighlighted
                            ? 'bg-cyan-500/20 text-cyan-200'
                            : isSelected
                              ? 'bg-slate-800/80 text-white'
                              : 'text-slate-300 hover:bg-slate-800/60'
                        }`}
                      >
                        <span className="min-w-0 truncate">{name}</span>
                        {isSelected && (
                          <span className="shrink-0 text-[10px] font-sans text-cyan-400">เลือกอยู่</span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}

            <div className="border-t border-slate-800 bg-surface-950/70 px-3 py-1.5 text-[11px] text-slate-500">
              {hasQuery
                ? `แสดง ${filtered.length} จาก ${options.length} branch`
                : `ทั้งหมด ${options.length} branch — พิมพ์เพื่อค้นหา`}
            </div>
          </div>
        )}

        <p className="text-[11px] text-slate-500">
          พบ {branches.length} branch จาก Repository (คลิกเพื่อค้นหาและเลือก)
        </p>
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
        className={INPUT_CLASS}
      />
      {failed && (
        <p className="text-[11px] text-amber-300/90">
          ดึงรายการ Branch ไม่ได้ (ตรวจสอบ URL หรือ Credential) พิมพ์ชื่อ Branch เองได้เลย
        </p>
      )}
    </div>
  );
}
