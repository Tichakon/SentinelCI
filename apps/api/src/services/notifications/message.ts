import type { ComparisonWarning } from '../scan-comparison.js';
import type { NotificationEvent, ScanSummaryCounts, ScanTrigger } from '@scanner/db';

export interface ScanMessage {
  test: boolean;
  events: NotificationEvent[];
  project: { id: string; name: string };
  scan: {
    id: string;
    branch: string;
    commitSha: string | null;
    status: string;
    trigger: ScanTrigger;
    finishedAt: string | null;
    url: string;
  };
  /** Null when the scan ended without results. */
  severity: Required<ScanSummaryCounts> | null;
  /** Null when the scan has no earlier one to compare with. */
  newFindings: { critical: number; high: number; uncompared: number } | null;
  /** Settings that differ from the earlier scan and may explain the difference. */
  warnings: ComparisonWarning[];
}

const oneLine = (text: string) => text.replace(/[\r\n\t]+/g, ' ').trim();
const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function messageTitle(m: ScanMessage): string {
  const name = oneLine(m.project.name);
  if (m.test) return `ทดสอบการแจ้งเตือน: ${name}`;
  if (m.events.includes('new_critical_high')) return `พบช่องโหว่ร้ายแรงใหม่: ${name}`;
  if (m.scan.status === 'failed') return `สแกนไม่สำเร็จ: ${name}`;
  return `สแกนเสร็จแล้ว: ${name}`;
}

const WARNINGS: Record<ComparisonWarning, string> = {
  pipeline_changed: 'Pipeline ต่างจากสแกนก่อนหน้า จำนวนใหม่อาจมาจากการตั้งค่า',
  ignore_paths_changed: 'Ignore Paths ต่างจากสแกนก่อนหน้า จำนวนใหม่อาจมาจากการตั้งค่า',
};

function facts(m: ScanMessage): Array<[string, string]> {
  if (m.test) {
    return [['ข้อความ', 'ช่องทางนี้ตั้งค่าถูกต้อง ข้อความนี้ไม่ได้มาจากสแกนจริง']];
  }
  const s = m.severity;
  const rows: Array<[string, string]> = [
    ['Branch', oneLine(m.scan.branch)],
    ['สถานะ', m.scan.status === 'failed' ? 'ไม่สำเร็จ' : 'สำเร็จ'],
    ['เริ่มโดย', m.scan.trigger === 'schedule' ? 'ตารางเวลา' : 'ผู้ใช้'],
  ];
  if (!s) {
    return [...rows, ['ผลสแกน', 'ไม่มีผล เพราะสแกนจบก่อนได้รายงาน']];
  }
  rows.push(
    [
      'ช่องโหว่ใหม่',
      m.newFindings
        ? `Critical ${m.newFindings.critical}, High ${m.newFindings.high}`
        : 'ไม่มีสแกนก่อนหน้าให้เทียบ',
    ],
    ['ทั้งหมด', `Critical ${s.critical}, High ${s.high}, Medium ${s.medium}, Low ${s.low}, Info ${s.info}`],
  );
  if (m.newFindings?.uncompared) {
    rows.push(['เทียบไม่ได้', `${m.newFindings.uncompared} รายการ เพราะสแกนก่อนหน้าไม่มีรายงานของเครื่องมือนั้นครบ`]);
  }
  for (const warning of m.warnings) {
    rows.push(['ข้อควรระวัง', WARNINGS[warning]]);
  }
  return rows;
}

export function webhookPayload(m: ScanMessage): object {
  return { version: 1, ...m };
}

/**
 * Adaptive Card in the envelope that a Teams "Workflows" webhook expects. Text runs are used
 * because, unlike text blocks, they show project and branch names literally instead of as Markdown.
 */
export function teamsPayload(m: ScanMessage): object {
  const line = (runs: object[]) => ({ type: 'RichTextBlock', spacing: 'Small', inlines: runs });
  const run = (text: string, extra: object = {}) => ({ type: 'TextRun', text, ...extra });
  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        contentUrl: null,
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body: [
            line([run(messageTitle(m), { size: 'Medium', weight: 'Bolder' })]),
            ...facts(m).map(([label, value]) => line([run(`${label}: `, { weight: 'Bolder' }), run(value)])),
          ],
          actions: [{ type: 'Action.OpenUrl', title: 'เปิดใน SentinelCI', url: m.scan.url }],
        },
      },
    ],
  };
}

export function emailContent(m: ScanMessage): { subject: string; text: string; html: string } {
  const title = messageTitle(m);
  const rows = facts(m);
  return {
    subject: `[SentinelCI] ${title}`,
    text: [title, '', ...rows.map(([label, value]) => `${label}: ${value}`), '', m.scan.url].join('\n'),
    html:
      `<div style="font-family:sans-serif;font-size:14px"><h2 style="font-size:18px">${escapeHtml(title)}</h2><table>` +
      rows
        .map(
          ([label, value]) =>
            `<tr><td style="padding:4px 12px 4px 0;color:#555">${escapeHtml(label)}</td><td>${escapeHtml(value)}</td></tr>`,
        )
        .join('') +
      `</table><p><a href="${escapeHtml(m.scan.url)}">เปิดใน SentinelCI</a></p></div>`,
  };
}
