import {
  type Change,
  type ComparisonReport,
  type Compatibility,
  impactedOperations,
  plural,
  type ServiceResult,
  type WorkspaceReport,
} from '@apicompare/core';

export type AnyReport = ComparisonReport | WorkspaceReport;

export function isWorkspace(report: AnyReport): report is WorkspaceReport {
  return 'kind' in report && report.kind === 'workspace';
}

/** Treats a single comparison as a workspace with one service, so that renderers handle one shape. */
export function servicesOf(report: AnyReport): ServiceResult[] {
  if (isWorkspace(report)) return report.services;
  return [{ name: report.new.title || 'API', status: 'compared', report }];
}

export const HEADINGS: Record<Compatibility, string> = {
  breaking: 'Breaking',
  risky: 'Needs review',
  behavioural: 'Behaviour',
  compatible: 'Compatible',
};

/** Groups active changes by compatibility, worst first. Suppressed changes are listed separately. */
export function groupChanges(report: ComparisonReport): {
  active: Map<Compatibility, Change[]>;
  suppressed: Change[];
} {
  const active = new Map<Compatibility, Change[]>();
  const suppressed: Change[] = [];
  for (const change of report.changes) {
    if (change.suppression) suppressed.push(change);
    else active.set(change.compatibility, [...(active.get(change.compatibility) ?? []), change]);
  }
  return { active, suppressed };
}

/** Splits `text with \`code\` spans` so that each renderer can escape both parts its own way. */
export function spans(text: string): { code: boolean; text: string }[] {
  return text
    .split('`')
    .map((part, i, all) => ({ code: i % 2 === 1 && i < all.length - 1, text: part }))
    .filter((s) => s.text !== '');
}

export function affectedSummary(change: Change, limit = 3): string {
  const labels = impactedOperations(change).map((op) => op.label);
  if (labels.length === 0) return '';
  const shown = labels.slice(0, limit).join(', ');
  return labels.length > limit ? `${shown} and ${labels.length - limit} more` : shown;
}

/** Whether naming the affected operations adds anything to the location of the change. */
export function reachesFurther(change: Change): boolean {
  const ops = impactedOperations(change);
  return ops.length > 1 || (ops.length === 1 && change.location.scope !== 'operation');
}

export function headline(report: AnyReport): string {
  const counts = report.summary.compatibility;
  if (counts.breaking > 0) return plural(counts.breaking, 'breaking change');
  if (isWorkspace(report) && report.summary.failed > 0)
    return `${plural(report.summary.failed, 'service')} could not be compared`;
  if (counts.risky > 0)
    return `${counts.risky} ${counts.risky === 1 ? 'change needs' : 'changes need'} review`;
  if (counts.behavioural + counts.compatible > 0) return 'No breaking changes';
  if (report.summary.suppressed > 0) return 'Only accepted changes';
  if (isWorkspace(report) && !report.services.some((s) => s.status === 'compared'))
    return 'Nothing to compare with yet';
  return 'No changes';
}
