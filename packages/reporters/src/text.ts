import type {
  Change,
  ComparisonReport,
  Compatibility,
  ServiceResult,
  WorkspaceReport,
} from '@apicompare/core';
import { plural } from '@apicompare/core';
import {
  type AnyReport,
  affectedSummary,
  groupChanges,
  HEADINGS,
  isWorkspace,
  reachesFurther,
  servicesOf,
} from './common.js';

type Paint = (text: string) => string;

/** Terminal colours, injected so that this package does not decide whether colours are supported. */
export interface TextStyle {
  bold: Paint;
  dim: Paint;
  red: Paint;
  yellow: Paint;
  blue: Paint;
  green: Paint;
}

const plain: Paint = (text) => text;
const NO_STYLE: TextStyle = { bold: plain, dim: plain, red: plain, yellow: plain, blue: plain, green: plain };

export interface TextOptions {
  style?: TextStyle;
  /** Also lists compatible changes, risk factors and rule ids in full. */
  verbose?: boolean;
  /** Column to wrap at. */
  width?: number;
}

const SYMBOLS: Record<Compatibility, string> = {
  breaking: '✖',
  risky: '▲',
  behavioural: '●',
  compatible: '✔',
};

export function renderText(report: AnyReport, options: TextOptions = {}): string {
  const style = options.style ?? NO_STYLE;
  const context = { style, verbose: options.verbose ?? false, width: Math.max(60, options.width ?? 100) };
  const sections = servicesOf(report).map((service) => renderService(service, isWorkspace(report), context));
  if (isWorkspace(report)) sections.push(renderWorkspace(report, context));
  return `${sections.join('\n\n')}\n`;
}

interface Context {
  style: TextStyle;
  verbose: boolean;
  width: number;
}

const colourOf = (style: TextStyle, compatibility: Compatibility): Paint =>
  ({ breaking: style.red, risky: style.yellow, behavioural: style.blue, compatible: style.green })[
    compatibility
  ];

function renderService(service: ServiceResult, named: boolean, context: Context): string {
  const { style } = context;
  const title = named ? `${style.bold(clean(service.name))}  ` : '';
  if (!service.report) {
    const paint = service.status === 'failed' ? style.red : style.dim;
    return `${title}${paint(service.status === 'failed' ? 'could not be compared' : 'not compared')}: ${clean(service.message ?? '')}`;
  }
  const { report } = service;
  const lines = [`${title}${heading(report, style)}`];
  const { active, suppressed } = groupChanges(report);
  for (const [compatibility, changes] of active) {
    const paint = colourOf(style, compatibility);
    lines.push(
      '',
      paint(style.bold(`${SYMBOLS[compatibility]} ${HEADINGS[compatibility]} (${changes.length})`)),
    );
    if (compatibility === 'compatible' && !context.verbose) {
      lines.push(style.dim(`  ${summariseRules(changes)}`), style.dim('  Use --verbose to list them.'));
    } else {
      for (const change of changes) lines.push(...renderChange(change, context));
    }
  }
  if (suppressed.length > 0) {
    lines.push('', style.dim(`○ Accepted (${suppressed.length})`));
    for (const change of suppressed) {
      lines.push(
        style.dim(
          `  ${clean(change.title)} · ${clean(change.path)} · ${clean(change.suppression?.reason ?? '')}`,
        ),
      );
    }
  }
  if (report.changes.length === 0) lines.push('', style.green('✔ No changes'));
  lines.push('', ...renderVerdict(report, context));
  return lines.join('\n');
}

function heading(report: ComparisonReport, style: TextStyle): string {
  const version = (v: string): string => clean(v) || 'unversioned';
  return `${style.bold(clean(report.new.title))} ${version(report.old.version)} → ${version(report.new.version)}`;
}

function renderChange(change: Change, { style, verbose, width }: Context): string[] {
  const paint = colourOf(style, change.compatibility);
  const lines = [
    `  ${paint(change.severity.padEnd(8))} ${style.bold(clean(change.title).replaceAll('`', ''))}`,
  ];
  const detail = (text: string, tint: Paint = plain): void => {
    for (const line of wrap(clean(text).replaceAll('`', ''), width - 11))
      lines.push(`           ${tint(line)}`);
  };
  detail(`at ${change.path}`, style.dim);
  detail(change.explanation);
  if (change.suggestion && change.compatibility !== 'compatible') detail(`→ ${change.suggestion}`);
  if (reachesFurther(change)) detail(`affects ${affectedSummary(change, verbose ? 50 : 3)}`, style.dim);
  if (verbose && change.risk.factors.length > 0) {
    detail(
      `risk ${change.risk.score} = ${change.risk.factors.map((f) => `${signed(f.points)} ${f.reason}`).join(', ')}`,
      style.dim,
    );
  }
  for (const { note, author } of change.annotations)
    detail(`note: ${note}${author ? ` (${author})` : ''}`, style.blue);
  detail(verbose ? `${change.ruleId} · id ${change.id}` : change.ruleId, style.dim);
  lines.push('');
  return lines;
}

function renderVerdict(report: ComparisonReport, { style, width }: Context): string[] {
  const { risk, version } = report;
  const bump =
    version.sufficient === false
      ? style.yellow(`${version.recommended}, but only a ${version.declared} bump was declared`)
      : version.recommended;
  const lines = [
    `${style.bold('Risk')} ${risk.score}/100 (${risk.level})   ${style.bold('Version bump')} ${bump}   ${style.dim(`policy ${report.policy}`)}`,
  ];
  if (risk.score > 0) lines.push(...wrap(clean(risk.explanation).replaceAll('`', ''), width).map(style.dim));
  for (const side of [report.old, report.new]) {
    const errors = side.diagnostics.filter((d) => d.severity === 'error');
    if (errors.length === 0) continue;
    lines.push(
      style.yellow(
        `${plural(errors.length, 'problem')} in ${clean(side.title)} ${clean(side.version)}; the comparison may be incomplete:`,
      ),
    );
    for (const d of errors.slice(0, 5))
      lines.push(style.yellow(`  ${clean(d.message)}${d.pointer ? ` (${clean(d.pointer)})` : ''}`));
  }
  for (const notice of report.notices) lines.push(style.yellow(clean(notice)));
  if (report.passed) lines.push(style.green(style.bold('PASSED')));
  else
    for (const violation of report.violations)
      lines.push(`${style.red(style.bold('FAILED'))} ${violation.message}`);
  return lines;
}

function renderWorkspace(report: WorkspaceReport, { style }: Context): string {
  const { compatibility, services, failed } = report.summary;
  const lines = [
    style.bold('Workspace'),
    `${plural(services, 'service')}, ${failed} failed · ${compatibility.breaking} breaking, ${compatibility.risky} to review, ` +
      `${compatibility.behavioural} behavioural, ${compatibility.compatible} compatible`,
  ];
  for (const impact of report.downstream) {
    const paint = impact.worst === 'breaking' ? style.red : style.yellow;
    const indirect =
      impact.indirect.length > 0 ? `, and through it ${impact.indirect.map(clean).join(', ')}` : '';
    lines.push(
      paint(
        `${clean(impact.consumer)} uses ${clean(impact.provider)} and is affected by ${plural(impact.changes.length, 'change')}${indirect}`,
      ),
    );
  }
  lines.push(report.passed ? style.green(style.bold('PASSED')) : style.red(style.bold('FAILED')));
  return lines.join('\n');
}

function summariseRules(changes: readonly Change[]): string {
  const counts = new Map<string, number>();
  for (const { ruleId } of changes) counts.set(ruleId, (counts.get(ruleId) ?? 0) + 1);
  return [...counts].map(([rule, n]) => (n > 1 ? `${n}× ${rule}` : rule)).join(', ');
}

const signed = (points: number): string => (points < 0 ? `−${-points}` : `+${points}`);

/** Strips control characters: a specification must not be able to send escape sequences to the terminal. */
function clean(text: string): string {
  return text.replace(/\p{Cc}+/gu, ' ');
}

function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line !== '' && line.length + word.length + 1 > width) {
      lines.push(line);
      line = word;
    } else {
      line = line === '' ? word : `${line} ${word}`;
    }
  }
  if (line !== '') lines.push(line);
  return lines;
}
