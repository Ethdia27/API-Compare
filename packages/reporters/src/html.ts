import {
  type Change,
  COMPATIBILITIES,
  type ComparisonReport,
  type Compatibility,
  formatValue,
  type JsonValue,
  plural,
  type ServiceResult,
  VERSION,
  type WorkspaceReport,
} from '@apicompare/core';
import { type AnyReport, HEADINGS, headline, isWorkspace, servicesOf, spans } from './common.js';
import { SCRIPT, STYLES } from './html-assets.js';

export interface HtmlOptions {
  title?: string;
  /** Shown in the footer. Left out by default so that equal comparisons give identical files. */
  generatedAt?: Date;
}

/** Markup that is safe to insert. Only the `html` tag creates it, and that escapes every interpolated value. */
class Markup {
  constructor(readonly text: string) {}
}

type Content = string | number | Markup | undefined | false | null | Content[];

function html(strings: TemplateStringsArray, ...values: Content[]): Markup {
  return new Markup(strings.reduce((out, part, i) => out + toText(values[i - 1]) + part));
}

function toText(value: Content): string {
  if (value === undefined || value === null || value === false) return '';
  if (value instanceof Markup) return value.text;
  if (Array.isArray(value)) return value.map(toText).join('');
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const ICONS: Record<Compatibility, Markup> = {
  breaking: html`<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm3 9-1 1-2-2-2 2-1-1 2-2-2-2 1-1 2 2 2-2 1 1-2 2Z"/></svg>`,
  risky: html`<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5 15.5 14.5H.5L8 1.5Zm-.75 5v4h1.5v-4h-1.5Zm0 5v1.5h1.5v-1.5h-1.5Z"/></svg>`,
  behavioural: html`<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm-.75 3h1.5v1.5h-1.5V4Zm0 3h1.5v5h-1.5V7Z"/></svg>`,
  compatible: html`<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm-1.2 10L4 8.2l1-1 1.8 1.8L11 4.8l1 1L6.8 11Z"/></svg>`,
};

/** A single file without external resources. Readable without JavaScript, which only adds filtering. */
export function renderHtml(report: AnyReport, options: HtmlOptions = {}): string {
  const services = servicesOf(report);
  const title = options.title ?? (isWorkspace(report) ? 'API compatibility report' : services[0]!.name);
  const page = html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${title}: ${headline(report)}</title>
<style>${new Markup(STYLES)}</style>
</head>
<body>
<header class="top">
  <p class="brand">APICompare</p>
  <h1>${title}</h1>
  <p class="verdict ${report.passed ? 'pass' : 'fail'}">${report.passed ? ICONS.compatible : ICONS.breaking} ${report.passed ? 'Passed' : 'Failed'}: ${headline(report)}</p>
</header>
<main>
${isWorkspace(report) && renderWorkspace(report)}
${isWorkspace(report) && filters(services)}
${services.map((s, i) => renderService(s, i, isWorkspace(report)))}
<p class="empty" id="no-match" hidden>No change matches the filters.</p>
</main>
<footer>APICompare ${VERSION}${options.generatedAt && html` · generated <time datetime="${options.generatedAt.toISOString()}">${options.generatedAt.toUTCString()}</time>`}</footer>
<script>${new Markup(SCRIPT)}</script>
</body>
</html>
`;
  return page.text;
}

function renderWorkspace(report: WorkspaceReport): Markup {
  return html`<section class="card">
<h2>Services</h2>
<div class="scroll"><table>
<thead><tr><th>Service</th><th class="num">Breaking</th><th class="num">Review</th><th class="num">Compatible</th><th class="num">Risk</th><th>Result</th></tr></thead>
<tbody>${report.services.map(({ name, report: r, status, message }, i) =>
    r
      ? html`<tr><td><a href="#service-${i}">${name}</a></td><td class="num">${r.summary.compatibility.breaking}</td><td class="num">${r.summary.compatibility.risky}</td><td class="num">${r.summary.compatibility.compatible}</td><td class="num">${r.risk.score}</td><td>${r.passed ? badge('compatible', 'Passed') : badge('breaking', 'Failed')}</td></tr>`
      : html`<tr><td>${name}</td><td colspan="4" class="muted">${message}</td><td>${status === 'failed' ? badge('breaking', 'Error') : html`<span class="muted">New</span>`}</td></tr>`,
  )}</tbody>
</table></div>
${
  report.downstream.length > 0 &&
  html`<h3>Affected consumers</h3><ul class="plain">${report.downstream.map(
    (d) =>
      html`<li>${badge(d.worst, HEADINGS[d.worst])} <strong>${d.consumer}</strong> uses <strong>${d.provider}</strong> and is affected by ${plural(d.changes.length, 'change')}${d.indirect.length > 0 && html`<span class="muted">, which also reaches ${d.indirect.join(', ')}</span>`}</li>`,
  )}</ul>`
}
</section>`;
}

function filters(services: ServiceResult[]): Markup | false {
  const changes = services.flatMap((s) => s.report?.changes ?? []);
  if (changes.length < 2) return false;
  const categories = [...new Set(changes.map((c) => c.category))].sort();
  return html`<form class="filters" id="filters" hidden>
<input type="search" name="q" placeholder="Filter by path, rule or text" aria-label="Filter changes">
<fieldset><legend class="sr">Compatibility</legend>${COMPATIBILITIES.filter((c) =>
    changes.some((x) => x.compatibility === c),
  ).map(
    (c) =>
      html`<label><input type="checkbox" name="compatibility" value="${c}" checked><span class="chip ${c}">${ICONS[c]} ${HEADINGS[c]}</span></label>`,
  )}</fieldset>
<select name="category" aria-label="Category"><option value="">All categories</option>${categories.map((c) => html`<option>${c}</option>`)}</select>
</form>`;
}

function renderService(
  { name, report, message, status }: ServiceResult,
  index: number,
  named: boolean,
): Markup {
  if (!report)
    return html`<section class="card" id="service-${index}"><h2>${name}</h2><p>${status === 'failed' ? 'Could not be compared' : 'Not compared'}: ${message}</p></section>`;
  const errors = [report.old, report.new].flatMap((d) => d.diagnostics.filter((x) => x.severity === 'error'));
  return html`<section class="service" id="service-${index}">
${named && html`<h2>${name}</h2>`}
<div class="card">
<p class="versions"><code>${report.old.version || 'unversioned'}</code> → <code>${report.new.version || 'unversioned'}</code> <span class="muted">${report.new.format} ${report.new.formatVersion} · policy ${report.policy}</span></p>
<dl class="tiles">
${COMPATIBILITIES.map((c) => html`<div><dt>${ICONS[c]}<span>${HEADINGS[c]}</span></dt><dd class="${c}">${report.summary.compatibility[c]}</dd></div>`)}
<div><dt>Risk</dt><dd>${report.risk.score}<small>${report.risk.level}, out of 100</small></dd></div>
<div><dt>Version bump</dt><dd>${report.version.recommended}${report.version.sufficient === false && html`<small>${report.version.declared} declared</small>`}</dd></div>
</dl>
${segments(report)}
<p>${rich(report.risk.explanation)}</p>
${report.violations.map((v) => html`<p class="callout fail">${ICONS.breaking} ${v.message}</p>`)}
${report.version.sufficient === false && html`<p class="callout warn">${ICONS.risky} ${report.version.explanation}</p>`}
${report.notices.map((n) => html`<p class="callout warn">${ICONS.risky} ${n}</p>`)}
${
  errors.length > 0 &&
  html`<details class="callout warn"><summary>${ICONS.risky} ${errors.length} problem(s) in the specifications. The comparison may be incomplete.</summary><ul>${errors.map((d) => html`<li>${d.message} ${d.pointer && html`<code>${d.pointer}</code>`}</li>`)}</ul></details>`
}
</div>
${!named && filters([{ name, status, report }])}
${report.changes.length === 0 ? html`<p class="empty">The contract did not change.</p>` : html`<ol class="changes">${report.changes.map((c) => renderChange(c, named ? `${index}-${c.id}` : c.id))}</ol>`}
</section>`;
}

function segments(report: ComparisonReport): Markup | false {
  const { compatibility, total } = report.summary;
  if (total === 0) return false;
  const parts = COMPATIBILITIES.filter((c) => compatibility[c] > 0);
  const label = parts.map((c) => `${HEADINGS[c]} ${compatibility[c]}`).join(', ');
  return html`<div class="segments" role="img" aria-label="${label}">${parts.map((c) => html`<span class="${c}" style="flex-grow:${compatibility[c]}" title="${HEADINGS[c]}: ${compatibility[c]}"></span>`)}</div>`;
}

function badge(kind: Compatibility, text: string): Markup {
  return html`<span class="badge ${kind}">${ICONS[kind]} ${text}</span>`;
}

function renderChange(change: Change, anchor: string): Markup {
  const searchable = [
    change.title,
    change.path,
    change.ruleId,
    change.explanation,
    ...change.affectedOperations.map((o) => o.label),
  ];
  return html`<li class="change${change.suppression && ' suppressed'}" id="${anchor}" data-compatibility="${change.compatibility}" data-category="${change.category}" data-text="${searchable.join(' ').toLowerCase()}">
<details${change.compatibility === 'breaking' && !change.suppression && new Markup(' open')}>
<summary>${badge(change.compatibility, change.suppression ? 'Accepted' : HEADINGS[change.compatibility])}<span class="title">${rich(change.title)}<span class="path">${change.path}</span></span><span class="severity">${change.severity}</span></summary>
<div class="body">
${change.suppression && html`<p class="callout">Accepted: ${change.suppression.reason}${change.suppression.approvedBy && ` (${change.suppression.approvedBy})`}${change.suppression.expires && `, until ${change.suppression.expires}`}</p>`}
${change.annotations.map((a) => html`<p class="callout">${a.note}${a.author && html` <span class="muted">${a.author}</span>`}</p>`)}
${
  change.assessments.length > 1
    ? html`<dl class="directions">${change.assessments.map((a) => html`<div><dt>${a.direction === 'input' ? 'In requests' : a.direction === 'output' ? 'In responses' : 'Overall'} ${badge(a.compatibility, HEADINGS[a.compatibility])}</dt><dd>${rich(a.explanation)}</dd></div>`)}</dl>`
    : html`<p>${rich(change.explanation)}</p>`
}
${change.suggestion && change.compatibility !== 'compatible' && html`<p><strong>Suggestion:</strong> ${rich(change.suggestion)}</p>`}
${(change.before !== undefined || change.after !== undefined) && html`<table class="diff"><tbody>${row('Before', change.before)}${row('After', change.after)}</tbody></table>`}
${
  (change.location.scope !== 'operation' || change.affectedOperations.length > 1) &&
  change.affectedOperations.length > 0 &&
  html`<details class="nested"${change.affectedOperations.length <= 5 && new Markup(' open')}><summary>Used by ${plural(change.affectedOperations.length, 'operation')}</summary><ul class="plain">${change.affectedOperations.map((op) => html`<li>${badge(op.compatibility, HEADINGS[op.compatibility])} <code>${op.label}</code> <span class="muted">${op.usages.join(', ')}</span></li>`)}</ul></details>`
}
${
  change.risk.factors.length > 0 &&
  html`<details class="nested"><summary>Risk ${change.risk.score}</summary><ul>${change.risk.factors.map((f) => html`<li><span class="points">${f.points > 0 && '+'}${f.points}</span> ${f.reason}</li>`)}</ul></details>`
}
<p class="meta">Rule <code>${change.ruleId}</code> · id <code>${change.id}</code>${change.sources.old && html` · old <code>${change.sources.old}</code>`}${change.sources.new && html` · new <code>${change.sources.new}</code>`}</p>
</div>
</details>
</li>`;
}

function row(label: string, value: JsonValue | undefined): Markup {
  const text =
    typeof value === 'string' ? value : value === undefined || value === null ? '' : formatValue(value, 2000);
  return html`<tr><th scope="row">${label}</th><td>${text === '' ? html`<span class="muted">none</span>` : html`<code>${text}</code>`}</td></tr>`;
}

function rich(text: string): Markup[] {
  return spans(text).map((s) => (s.code ? html`<code>${s.text}</code>` : html`${s.text}`));
}
