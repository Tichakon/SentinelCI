'use client';

import React, { useMemo, useState } from 'react';
import type { ScanEolItem, ScanEolReport } from '@/lib/api';

const PRODUCT_TO_ENDOFLIFE_SLUG: Record<string, string> = {
  nodejs: 'nodejs',
  nextjs: 'nextjs',
  react: 'react',
  vue: 'vue',
  angular: 'angular',
  nuxt: 'nuxt',
  bootstrap: 'bootstrap',
  python: 'python',
  django: 'django',
  go: 'go',
  php: 'php',
  laravel: 'laravel',
  symfony: 'symfony',
  java: 'eclipse-temurin',
  'spring-boot': 'spring-boot',
  ruby: 'ruby',
  dotnet: 'dotnet',
  rails: 'rails',
  alpine: 'alpine',
  debian: 'debian',
  ubuntu: 'ubuntu',
  postgresql: 'postgresql',
  mysql: 'mysql',
  mariadb: 'mariadb',
  mongodb: 'mongodb',
  redis: 'redis',
  nginx: 'nginx',
};

function getEndOfLifeUrl(product: string): string | null {
  const slug = PRODUCT_TO_ENDOFLIFE_SLUG[product];
  return slug ? `https://endoflife.date/${slug}` : null;
}

function eolStatusBadge(status: ScanEolItem['status']): { label: string; className: string } {
  switch (status) {
    case 'eol':
      return {
        label: 'EOL (หมดอายุแล้ว)',
        className: 'bg-rose-500/20 text-rose-300 ring-1 ring-rose-500/40',
      };
    case 'eos-soon':
      return {
        label: 'EOS เร็ว ๆ นี้',
        className: 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/40',
      };
    case 'supported':
      return {
        label: 'Supported',
        className: 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/40',
      };
    default:
      return {
        label: 'Unknown',
        className: 'bg-slate-600/30 text-slate-300 ring-1 ring-slate-500/40',
      };
  }
}

export function EolStatusCard({ report }: { report: ScanEolReport }) {
  const [onlyRisk, setOnlyRisk] = useState(false);

  const visibleItems = useMemo(() => {
    if (!onlyRisk) return report.items;
    return report.items.filter((i) => i.status === 'eol' || i.status === 'eos-soon');
  }, [onlyRisk, report.items]);

  return (
    <div className="rounded-lg border border-slate-800 bg-surface-900 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-white">EOL / EOS Status</h2>
          <p className="mt-0.5 text-xs text-slate-400">
            ตรวจสอบเวอร์ชัน Runtime และ Base Image (เกณฑ์เตือน EOS ≤ {report.eosWarningDays} วัน · Snapshot {report.snapshotDate})
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-rose-500/20 px-2.5 py-0.5 text-xs font-medium text-rose-300 ring-1 ring-rose-500/40">
            EOL: {report.counts.eol}
          </span>
          <span className="rounded-full bg-amber-500/20 px-2.5 py-0.5 text-xs font-medium text-amber-300 ring-1 ring-amber-500/40">
            EOS เร็ว ๆ นี้: {report.counts.eosSoon}
          </span>
          <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-300 ring-1 ring-emerald-500/40">
            Supported: {report.counts.supported}
          </span>
          {report.counts.unknown > 0 && (
            <span className="rounded-full bg-slate-600/30 px-2.5 py-0.5 text-xs font-medium text-slate-300 ring-1 ring-slate-500/40">
              Unknown: {report.counts.unknown}
            </span>
          )}
        </div>
      </div>

      {report.items.length === 0 ? (
        <p className="mt-4 text-xs text-slate-400">
          ไม่พบไฟล์กำหนดเวอร์ชันที่รองรับ (package.json, .nvmrc, pyproject.toml, requirements.txt, go.mod, composer.json, pom.xml, Gemfile, Dockerfile, docker-compose.yml)
        </p>
      ) : (
        <>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-slate-400">
              แสดง {visibleItems.length} จาก {report.items.length} รายการ
            </span>
            <button
              type="button"
              onClick={() => setOnlyRisk((v) => !v)}
              className={`rounded-md border px-2.5 py-1 text-xs font-medium transition ${
                onlyRisk
                  ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                  : 'border-slate-700 bg-surface-800 text-slate-300 hover:bg-surface-700'
              }`}
            >
              {onlyRisk ? 'แสดงเฉพาะ EOL / EOS เร็ว ๆ นี้' : 'กรองเฉพาะที่มีความเสี่ยง'}
            </button>
          </div>

          <div className="mt-3 overflow-x-auto rounded-md border border-slate-800">
            <table className="min-w-full divide-y divide-slate-800 text-left text-xs">
              <thead className="bg-surface-950/80 text-slate-400">
                <tr>
                  <th className="px-3 py-2 font-medium">เทคโนโลยี</th>
                  <th className="px-3 py-2 font-medium">เวอร์ชันที่พบ</th>
                  <th className="px-3 py-2 font-medium">สถานะ</th>
                  <th className="px-3 py-2 font-medium">วันหมดอายุ (EOL)</th>
                  <th className="px-3 py-2 font-medium">ไฟล์ต้นทาง</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 bg-surface-900">
                {visibleItems.map((item, idx) => {
                  const badge = eolStatusBadge(item.status);
                  const refUrl = getEndOfLifeUrl(item.product);
                  return (
                    <tr key={`${item.sourcePath}-${item.product}-${item.detectedVersion}-${idx}`}>
                      <td className="whitespace-nowrap px-3 py-2 font-medium text-slate-100">
                        {refUrl ? (
                          <a
                            href={refUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-cyan-300 underline decoration-cyan-500/40 underline-offset-2 hover:text-cyan-200"
                            title={`ตรวจสอบรอบสนับสนุนจริงบน endoflife.date (${refUrl})`}
                          >
                            {`${item.displayName} \u2197`}
                          </a>
                        ) : (
                          item.displayName
                        )}
                        <span className="ml-1.5 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                          {item.ecosystem}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 font-mono text-slate-300">
                        {item.detectedVersion}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">
                        <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${badge.className}`}>
                          {badge.label}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 font-mono text-slate-300">
                        {item.eolDate ?? '—'}
                        {item.daysUntilEol !== null && item.status === 'eos-soon' && (
                          <span className="ml-1.5 text-[11px] text-amber-300">
                            (เหลือ {item.daysUntilEol} วัน)
                          </span>
                        )}
                      </td>
                      <td className="max-w-[220px] truncate px-3 py-2 font-mono text-slate-400" title={item.sourcePath}>
                        {item.sourcePath}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
