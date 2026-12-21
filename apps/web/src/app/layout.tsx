import type { Metadata } from 'next';
import Link from 'next/link';
import React from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'SentinelCI — GitLab CI Security Scanner',
  description:
    'Standalone GitLab CI security scanner with ephemeral Docker execution, live logs, and DefectDojo/SonarQube integration.',
};

const navItems = [
  { href: '/', label: 'Dashboard', badge: 'Overview' },
  { href: '/projects', label: 'Projects', badge: 'Repos' },
  { href: '/scans/new', label: 'New Scan', badge: 'Launch' },
  { href: '/templates', label: 'Templates', badge: 'YAML' },
  { href: '/settings', label: 'Settings', badge: 'Admin' },
  { href: '/guide', label: 'คู่มือการใช้งาน', badge: 'Guide' },
];

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-surface-950 text-slate-100 antialiased">
        <div className="flex min-h-screen flex-col md:flex-row">
          {/* Sidebar Navigation */}
          <aside className="w-full border-b border-slate-800 bg-surface-900 md:w-64 md:flex-shrink-0 md:border-b-0 md:border-r">
            <div className="flex h-16 items-center justify-between border-b border-slate-800 px-5">
              <Link href="/" className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-cyan-500/20 text-sm font-bold text-cyan-300 ring-1 ring-cyan-500/40">
                  SC
                </div>
                <div>
                  <div className="text-sm font-semibold tracking-tight text-white">
                    SentinelCI
                  </div>
                  <div className="text-[11px] text-slate-400">DevSecOps Scanner</div>
                </div>
              </Link>
            </div>

            <nav className="flex flex-row gap-1 overflow-x-auto p-3 md:flex-col md:space-y-1">
              {navItems.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className="flex items-center justify-between rounded-md px-3 py-2 text-sm font-medium text-slate-300 transition-colors hover:bg-surface-800 hover:text-white"
                >
                  <span>{item.label}</span>
                  <span className="hidden rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-normal text-slate-400 md:inline-block">
                    {item.badge}
                  </span>
                </Link>
              ))}
            </nav>

            <div className="hidden border-t border-slate-800 p-4 text-xs text-slate-500 md:block">
              <div className="font-medium text-slate-400">Execution Mode</div>
              <p className="mt-1 leading-relaxed">
                Ephemeral isolated Docker runners with policy enforcement &amp; read-only report
                summaries.
              </p>
            </div>
          </aside>

          {/* Main Content Area */}
          <div className="flex min-w-0 flex-1 flex-col">
            <header className="flex h-16 items-center justify-between border-b border-slate-800 bg-surface-900/60 px-6 backdrop-blur">
              <div className="text-sm font-medium text-slate-300">
                Standalone GitLab CI Security Scanner
              </div>
              <div className="flex items-center gap-3">
                <Link
                  href="/scans/new"
                  className="rounded-md bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-cyan-500"
                >
                  + New Scan
                </Link>
                <Link
                  href="/settings"
                  className="rounded-md border border-slate-700 bg-surface-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-600 hover:text-white"
                >
                  Auth &amp; Policy
                </Link>
              </div>
            </header>

            <main className="min-w-0 flex-1 p-6">{children}</main>
          </div>
        </div>
      </body>
    </html>
  );
}
