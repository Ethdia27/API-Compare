import type { Compatibility } from './classification.js';
import { COMPATIBILITIES } from './classification.js';
import { type Change, type ComparisonReport, impactedOperations, type RiskLevel } from './report.js';
import { compareStrings, globMatch } from './util.js';

/** Declares that a service calls another one. Without `operations`, any operation may be used. */
export interface Dependency {
  service: string;
  /** Operation labels such as `GET /users/*`, globs allowed. */
  operations?: readonly string[];
}

export type ServiceStatus =
  /** Both versions were compared. */
  | 'compared'
  /** There is nothing to compare with yet. */
  | 'new'
  /** The comparison could not be carried out. */
  | 'failed';

export interface ServiceResult {
  name: string;
  status: ServiceStatus;
  /** Where the current specification came from. */
  spec?: string;
  /** Where the specification it was compared with came from. */
  baseline?: string;
  report?: ComparisonReport;
  /** Explains `new` and `failed`. */
  message?: string;
}

/** A consumer that uses operations affected by incompatible changes of a provider. */
export interface DownstreamImpact {
  provider: string;
  consumer: string;
  /** Ids of the breaking or risky changes that concern the consumer. */
  changes: string[];
  worst: Compatibility;
  /** Services that depend on the consumer in turn and may be affected through it. */
  indirect: string[];
}

export interface WorkspaceReport {
  schemaVersion: '1.0';
  kind: 'workspace';
  passed: boolean;
  summary: {
    services: number;
    failed: number;
    compatibility: Record<Compatibility, number>;
    suppressed: number;
    /** The highest risk of any service. Scores of independent services are not added up. */
    risk: { score: number; level: RiskLevel; service?: string };
  };
  services: ServiceResult[];
  downstream: DownstreamImpact[];
}

export interface WorkspaceEntry extends ServiceResult {
  dependsOn?: readonly Dependency[];
}

/** Combines the results of several services and works out which consumers a change reaches. */
export function combineReports(entries: readonly WorkspaceEntry[]): WorkspaceReport {
  const services = entries.map(({ dependsOn: _, ...service }) => service);
  const compatibility = Object.fromEntries(COMPATIBILITIES.map((c) => [c, 0])) as Record<
    Compatibility,
    number
  >;
  let suppressed = 0;
  let risk: WorkspaceReport['summary']['risk'] = { score: 0, level: 'none' };
  for (const { name, report } of services) {
    if (!report) continue;
    for (const key of COMPATIBILITIES) compatibility[key] += report.summary.compatibility[key];
    suppressed += report.summary.suppressed;
    if (report.risk.score > risk.score)
      risk = { score: report.risk.score, level: report.risk.level, service: name };
  }
  const isFailed = (s: ServiceResult): boolean => s.status === 'failed' || s.report?.passed === false;
  return {
    schemaVersion: '1.0',
    kind: 'workspace',
    passed: !services.some(isFailed),
    summary: {
      services: services.length,
      failed: services.filter(isFailed).length,
      compatibility,
      suppressed,
      risk,
    },
    services,
    downstream: findDownstream(entries),
  };
}

function findDownstream(entries: readonly WorkspaceEntry[]): DownstreamImpact[] {
  const consumersOf = new Map<string, string[]>();
  for (const { name, dependsOn } of entries) {
    for (const { service } of dependsOn ?? [])
      consumersOf.set(service, [...(consumersOf.get(service) ?? []), name]);
  }
  const impacts: DownstreamImpact[] = [];
  for (const { name: consumer, dependsOn } of entries) {
    for (const dependency of dependsOn ?? []) {
      const changes = entries.find((e) => e.name === dependency.service)?.report?.changes ?? [];
      const relevant = changes.filter((c) => concerns(c, dependency));
      if (relevant.length === 0) continue;
      impacts.push({
        provider: dependency.service,
        consumer,
        changes: relevant.map((c) => c.id),
        worst: relevant.some((c) => c.compatibility === 'breaking') ? 'breaking' : 'risky',
        indirect: transitiveConsumers(consumer, consumersOf, dependency.service),
      });
    }
  }
  return impacts.sort(
    (a, b) => compareStrings(a.provider, b.provider) || compareStrings(a.consumer, b.consumer),
  );
}

function concerns(change: Change, { operations }: Dependency): boolean {
  if (change.suppression || (change.compatibility !== 'breaking' && change.compatibility !== 'risky'))
    return false;
  if (!operations || change.affectedOperations.length === 0) return true;
  // Before a rename the consumer knew the operation under its old label.
  const labels = [change.location.label, ...impactedOperations(change).map((op) => op.label)];
  return operations.some((pattern) => labels.some((label) => globMatch(pattern, label)));
}

function transitiveConsumers(start: string, consumersOf: Map<string, string[]>, origin: string): string[] {
  const seen = new Set([start, origin]);
  const queue = [start];
  const found: string[] = [];
  for (let current = queue.shift(); current !== undefined; current = queue.shift()) {
    for (const next of consumersOf.get(current) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      found.push(next);
      queue.push(next);
    }
  }
  return found.sort(compareStrings);
}
