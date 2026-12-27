'use client';

import React, { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { api, type TemplateValidationResponse } from '@/lib/api';

const Editor = dynamic(() => import('./monaco-local'), {
  ssr: false,
  loading: () => <div className="p-4 text-sm text-slate-400">กำลังโหลดตัวแก้ไข...</div>,
});

export interface YamlEditorProps {
  value: string;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  height?: string;
  validation?: TemplateValidationResponse | null;
  isValidating?: boolean;
  autoValidate?: boolean;
  onValidationChange?: (result: TemplateValidationResponse | null) => void;
}

export function YamlEditor({
  value,
  onChange,
  readOnly = false,
  height = '420px',
  validation: externalValidation,
  isValidating: externalIsValidating = false,
  autoValidate = false,
  onValidationChange,
}: YamlEditorProps) {
  const [internalValidation, setInternalValidation] =
    useState<TemplateValidationResponse | null>(null);
  const [internalValidating, setInternalValidating] = useState(false);

  useEffect(() => {
    if (!autoValidate) {
      return;
    }

    const trimmed = value.trim();
    if (!trimmed) {
      setInternalValidating(false);
      setInternalValidation(null);
      onValidationChange?.(null);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      setInternalValidating(true);
      try {
        const result = await api.validateTemplate(value);
        if (!cancelled) {
          setInternalValidation(result);
          onValidationChange?.(result);
        }
      } catch (err) {
        if (!cancelled) {
          const fallback: TemplateValidationResponse = {
            valid: false,
            error: err instanceof Error ? err.message : 'Validation request failed',
          };
          setInternalValidation(fallback);
          onValidationChange?.(fallback);
        }
      } finally {
        if (!cancelled) {
          setInternalValidating(false);
        }
      }
    }, 550);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      setInternalValidating(false);
    };
  }, [value, autoValidate, onValidationChange]);

  const validation = externalValidation !== undefined ? externalValidation : internalValidation;
  const isValidating = externalIsValidating || internalValidating;

  const violations = validation?.policy?.violations ?? [];
  const warnings = validation?.pipeline?.warnings ?? [];

  return (
    <div className="overflow-hidden rounded-lg border border-slate-700 bg-surface-900">
      <div className="flex items-center justify-between border-b border-slate-700/80 bg-surface-800 px-3 py-2 text-xs text-slate-300">
        <div className="flex items-center gap-2">
          <span className="inline-block h-2 w-2 rounded-full bg-emerald-400" />
          <span className="font-mono font-medium">gitlab-ci.yml</span>
          {readOnly && (
            <span className="rounded bg-slate-700 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-slate-300">
              Read-only
            </span>
          )}
        </div>
        <div className="text-slate-400">
          {isValidating
            ? 'Validating YAML & policy...'
            : validation
              ? validation.valid
                ? 'Valid pipeline'
                : 'Validation issues detected'
              : 'YAML Editor'}
        </div>
      </div>

      <Editor
        height={height}
        language="yaml"
        theme="vs-dark"
        value={value}
        onChange={(next) => {
          if (!readOnly && onChange) {
            onChange(next ?? '');
          }
        }}
        options={{
          readOnly,
          minimap: { enabled: false },
          fontSize: 13,
          lineNumbers: 'on',
          scrollBeyondLastLine: false,
          wordWrap: 'on',
          tabSize: 2,
          automaticLayout: true,
        }}
      />

      {(isValidating || validation) && (
        <div className="border-t border-slate-700/80 bg-surface-950/90 px-4 py-3 text-xs">
          {isValidating ? (
            <div className="text-sky-300">Running GitLab CI parser and security policy checks...</div>
          ) : validation?.error ? (
            <div className="rounded border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-rose-200">
              <div className="font-semibold text-rose-300">YAML Parse Error</div>
              <div className="mt-1 font-mono whitespace-pre-wrap">{validation.error}</div>
            </div>
          ) : validation ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-3">
                <span
                  className={`inline-flex items-center rounded-full px-2.5 py-0.5 font-medium ${
                    validation.valid
                      ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/40'
                      : 'bg-rose-500/15 text-rose-300 ring-1 ring-rose-500/40'
                  }`}
                >
                  {validation.valid ? 'Policy Passed' : 'Policy Violations'}
                </span>
                {validation.pipeline && (
                  <span className="text-slate-400">
                    Stages: <strong className="text-slate-200">{validation.pipeline.stages.join(' -> ') || 'none'}</strong>{' '}
                    | Jobs: <strong className="text-slate-200">{validation.pipeline.jobCount}</strong>
                  </span>
                )}
              </div>

              {violations.length > 0 && (
                <div className="rounded border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-rose-200">
                  <div className="font-semibold text-rose-300">
                    Policy Errors ({violations.length})
                  </div>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4">
                    {violations.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}

              {warnings.length > 0 && (
                <div className="rounded border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-amber-200">
                  <div className="font-semibold text-amber-300">
                    Parser Warnings ({warnings.length})
                  </div>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4">
                    {warnings.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
