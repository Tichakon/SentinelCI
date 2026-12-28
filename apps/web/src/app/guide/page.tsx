import fs from 'node:fs/promises';
import path from 'node:path';
import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

export const dynamic = 'force-static';

export const metadata = {
  title: 'คู่มือการใช้งาน — SentinelCI',
};

async function loadGuide(): Promise<string> {
  const filePath = path.join(process.cwd(), 'content', 'USER_GUIDE.md');
  return fs.readFile(filePath, 'utf8');
}

function textOf(node: React.ReactNode): string {
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) return textOf(node.props.children);
  return typeof node === 'string' ? node : '';
}

/** Same ids as GitHub gives, so links inside the guide work in both places. */
const headingId = (children: React.ReactNode) =>
  textOf(children)
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N} _-]/gu, '')
    .replaceAll(' ', '-');

const components = {
  h1: (props: React.ComponentProps<'h1'>) => (
    <h1 className="mb-4 mt-2 text-2xl font-semibold tracking-tight text-white" {...props} />
  ),
  h2: (props: React.ComponentProps<'h2'>) => (
    <h2
      id={headingId(props.children)}
      className="mb-3 mt-8 scroll-mt-4 border-b border-slate-800 pb-2 text-xl font-semibold text-white"
      {...props}
    />
  ),
  h3: (props: React.ComponentProps<'h3'>) => (
    <h3
      id={headingId(props.children)}
      className="mb-2 mt-6 scroll-mt-4 text-base font-semibold text-cyan-300"
      {...props}
    />
  ),
  p: (props: React.ComponentProps<'p'>) => (
    <p className="my-3 leading-relaxed text-slate-300" {...props} />
  ),
  ul: (props: React.ComponentProps<'ul'>) => (
    <ul className="my-3 list-disc space-y-1.5 pl-6 text-slate-300" {...props} />
  ),
  ol: (props: React.ComponentProps<'ol'>) => (
    <ol className="my-3 list-decimal space-y-1.5 pl-6 text-slate-300" {...props} />
  ),
  li: (props: React.ComponentProps<'li'>) => <li className="leading-relaxed" {...props} />,
  a: (props: React.ComponentProps<'a'>) => (
    <a className="text-cyan-400 underline underline-offset-2 hover:text-cyan-300" {...props} />
  ),
  strong: (props: React.ComponentProps<'strong'>) => (
    <strong className="font-semibold text-slate-100" {...props} />
  ),
  hr: () => <hr className="my-8 border-slate-800" />,
  code: ({ className, children, ...props }: React.ComponentProps<'code'>) => {
    const isBlock = Boolean(className);
    return isBlock ? (
      <code className="font-mono text-xs text-slate-200" {...props}>
        {children}
      </code>
    ) : (
      <code
        className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[0.85em] [overflow-wrap:anywhere] text-cyan-200"
        {...props}
      >
        {children}
      </code>
    );
  },
  pre: (props: React.ComponentProps<'pre'>) => (
    <pre
      className="my-4 overflow-x-auto rounded-lg border border-slate-800 bg-surface-900 p-4 text-xs leading-relaxed"
      {...props}
    />
  ),
  table: (props: React.ComponentProps<'table'>) => (
    <div className="my-4 overflow-x-auto rounded-lg border border-slate-800">
      <table className="w-full text-left text-sm" {...props} />
    </div>
  ),
  thead: (props: React.ComponentProps<'thead'>) => (
    <thead className="bg-surface-800 text-slate-300" {...props} />
  ),
  th: (props: React.ComponentProps<'th'>) => (
    <th className="px-3 py-2 font-medium" {...props} />
  ),
  td: (props: React.ComponentProps<'td'>) => (
    <td className="border-t border-slate-800 px-3 py-2 text-slate-300" {...props} />
  ),
  blockquote: (props: React.ComponentProps<'blockquote'>) => (
    <blockquote
      className="my-4 border-l-2 border-cyan-500/60 pl-4 text-slate-400"
      {...props}
    />
  ),
};

export default async function GuidePage() {
  const markdown = await loadGuide();

  return (
    <article className="mx-auto max-w-4xl rounded-xl border border-slate-800 bg-surface-900 p-6 md:p-10">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {markdown}
      </ReactMarkdown>
    </article>
  );
}
