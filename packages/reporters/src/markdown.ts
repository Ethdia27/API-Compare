import type { Change, ComparisonReport, Compatibility, ServiceResult } from '@apicompare/core';
import { plural } from '@apicompare/core';
import {
  type AnyReport,
  affectedSummary,
  groupChanges,
  HEADINGS,
  headline,
  isWorkspace,
  reachesFurther,
  servicesOf,
  spans,
} from './common.js';

export interface MarkdownOptions {
  /** Upper limit in characters. GitHub rejects comments above 65,536. */
  maxLength?: number;
  /** Link to the full report, shown below the summary. */
  reportUrl?: string;
}

const ICONS: Record<Compatibility, string> = {
  breaking: '🔴',
  risky: '🟠',
  behavioural: '🔵',
  compatible: '🟢',
};

export function renderMarkdown(report: AnyReport, options: MarkdownOptions = {}): string {
  const maxLength = options.maxLength ?? 60_000;
  // Fewer rows per table until the text fits. The counts in the headings always stay complete.
  for (const rows of [200, 50, 20, 5, 0]) {
    const text = render(report, rows, options);
    if (text.length <= maxLength) return text;
  }
  return `${render(report, 0, options).slice(0, maxLength - 40)}\n\n_The report was shortened._\n`;
}

function render(report: AnyReport, rows: number, options: MarkdownOptions): string {
  const services = servicesOf(report);
  const lines = [`## ${report.passed ? '✅' : '❌'} API compatibility: ${headline(report)}`, ''];
  if (isWorkspace(report)) {
    lines.push('| Service | Breaking | Review | Risk | Result |', '| --- | ---: | ---: | ---: | --- |');
    for (const service of services) lines.push(serviceRow(service));
    lines.push('');
    if (report.downstream.length > 0) {
      lines.push('### Affected consumers', '');
      for (const impact of report.downstream) {
        const indirect =
          impact.indirect.length > 0 ? ` and, through it, ${impact.indirect.map(code).join(', ')}` : '';
        lines.push(
          `- ${ICONS[impact.worst]} ${code(impact.consumer)}${indirect}: ${plural(impact.changes.length, 'change')} in ${code(impact.provider)}`,
        );
      }
      lines.push('');
    }
  }
  for (const service of services) {
    if (isWorkspace(report)) {
      if (!service.report || service.report.changes.length === 0) continue;
      lines.push(`### ${escapeText(service.name)}`, '');
    }
    if (service.report) lines.push(...renderReport(service.report, rows));
  }
  if (options.reportUrl) lines.push(`[Full report](${encodeURI(options.reportUrl)})`, '');
  return `${lines.join('\n').trim()}\n`;
}

function serviceRow({ name, report, status, message }: ServiceResult): string {
  if (!report)
    return `| ${code(name)} | | | | ${status === 'failed' ? '❌' : '➖'} ${escapeText(message ?? status)} |`;
  const { compatibility } = report.summary;
  return `| ${code(name)} | ${compatibility.breaking} | ${compatibility.risky} | ${report.risk.score} (${report.risk.level}) | ${report.passed ? '✅ passed' : '❌ failed'} |`;
}

function renderReport(report: ComparisonReport, rows: number): string[] {
  const { version, risk } = report;
  const bump =
    version.sufficient === false
      ? `**${version.recommended}** ⚠️ ${escapeText(version.explanation)}`
      : `**${version.recommended}**`;
  const lines = [
    `${code(report.old.version || 'unversioned')} → ${code(report.new.version || 'unversioned')} · ` +
      `risk **${risk.score}/100** (${risk.level}) · version bump ${bump}`,
    '',
  ];
  for (const violation of report.violations) lines.push(`> ❌ ${escapeText(violation.message)}`);
  if (report.violations.length > 0) lines.push('');

  const { active, suppressed } = groupChanges(report);
  for (const [compatibility, changes] of active) {
    const title = `${ICONS[compatibility]} ${HEADINGS[compatibility]} (${changes.length})`;
    const folded = compatibility !== 'breaking';
    if (folded)
      lines.push(
        `<details${compatibility === 'risky' ? ' open' : ''}><summary><b>${title}</b></summary>`,
        '',
      );
    else lines.push(`**${title}**`, '');
    lines.push(...table(changes, rows));
    if (folded) lines.push('', '</details>');
    lines.push('');
  }
  if (suppressed.length > 0) {
    lines.push(
      `<details><summary>⚪ Accepted (${suppressed.length})</summary>`,
      '',
      '| Change | Reason |',
      '| --- | --- |',
    );
    for (const change of suppressed.slice(0, rows)) {
      const { reason = '', expires } = change.suppression ?? {};
      lines.push(
        `| ${rich(change.title)}<br>${code(change.path)} | ${escapeText(reason)}${expires ? ` (until ${escapeText(expires)})` : ''} |`,
      );
    }
    lines.push('', '</details>', '');
  }
  const errors = [...report.old.diagnostics, ...report.new.diagnostics].filter((d) => d.severity === 'error');
  if (errors.length > 0) {
    lines.push(
      `> ⚠️ ${plural(errors.length, 'problem')} in the specifications; the comparison may be incomplete. First: ${escapeText(errors[0]!.message)}`,
      '',
    );
  }
  for (const notice of report.notices) lines.push(`> ⚠️ ${escapeText(notice)}`, '');
  if (report.changes.length === 0) lines.push('The contract did not change.', '');
  return lines;
}

function table(changes: readonly Change[], rows: number): string[] {
  if (rows === 0) return ['_Omitted for length. See the full report._'];
  const lines = ['| Change | Why it matters |', '| --- | --- |'];
  for (const change of changes.slice(0, rows)) {
    const affected = reachesFurther(change) ? `<br>Affects ${escapeText(affectedSummary(change))}` : '';
    const notes = change.annotations.map((a) => `<br>📝 ${escapeText(a.note)}`).join('');
    const suggestion =
      change.suggestion && change.compatibility !== 'compatible' ? `<br>💡 ${rich(change.suggestion)}` : '';
    lines.push(
      `| **${rich(change.title)}**<br>${code(change.path)}${affected} | ${rich(change.explanation)}${suggestion}${notes}<br><sub>${escapeText(change.ruleId)} · ${change.id}</sub> |`,
    );
  }
  if (changes.length > rows) lines.push(`| _${changes.length - rows} more_ | |`);
  return lines;
}

function rich(text: string): string {
  return spans(text)
    .map((s) => (s.code ? code(s.text) : escapeText(s.text)))
    .join('');
}

/** Names come from pull requests of strangers: neutralise markup, table syntax and mentions. */
function escapeText(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\`*_{}[\]()#|~!]/g, '\\$&')
    .replace(/@/g, '@\u200b')
    .replace(/(https?):\/\//g, '$1:\u200b//');
}

function code(text: string): string {
  const content = text
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .replaceAll('`', "'")
    .replaceAll('|', '\\|')
    .trim();
  return content === '' ? '' : `\`${content}\``;
}
