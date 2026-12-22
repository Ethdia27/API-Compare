import {
  type Category,
  COMPATIBILITIES,
  type Compatibility,
  compareClassifications,
  SEVERITIES,
} from './classification.js';
import { describeChange } from './describe.js';
import { type DiffOptions, diffDocuments, type OperationUsage } from './diff/index.js';
import { nameSimilarity, spellingSimilarity } from './diff/similarity.js';
import { DocumentIndex } from './document-index.js';
import { type ChangeFact, formatLocation } from './facts.js';
import { DEFAULT_THRESHOLDS, evaluateThresholds, type Thresholds } from './gate.js';
import type { ApiDocument, Direction } from './ir.js';
import { type ChangeMatcher, matchesChange } from './matcher.js';
import {
  type AffectedOperation,
  type Annotation,
  type Assessment,
  type Change,
  type ComparisonReport,
  type DocumentSummary,
  REPORT_SCHEMA_VERSION,
  type ReportSummary,
  type Suppression,
} from './report.js';
import { assessRisk, type RiskOverrides, resolveRiskConfig, scoreChange } from './risk.js';
import {
  assess,
  type Detector,
  defaultSeverity,
  type Policy,
  type Rule,
  RuleSet,
  UNCLASSIFIED_RULE,
} from './rules.js';
import { adviseVersion } from './semver.js';
import { canonicalJson, compareStrings, globMatch, hash64 } from './util.js';

/** Accepts matching changes. Suppressed changes stay in the report but do not count. */
export interface IgnoreRule extends Suppression {
  match: ChangeMatcher;
}

export interface AnnotationRule extends Annotation {
  match: ChangeMatcher;
}

export interface CompareOptions extends DiffOptions {
  rules: readonly Rule[] | RuleSet;
  detectors?: readonly Detector[];
  policy?: Policy;
  risk?: RiskOverrides;
  thresholds?: Thresholds;
  ignore?: readonly IgnoreRule[];
  annotations?: readonly AnnotationRule[];
  /** Reference date for expiring ignore rules. The only input that is not part of the documents or options. */
  now?: Date;
}

/** Raised for comparisons that cannot produce a meaningful result. */
export class ComparisonError extends Error {
  override readonly name = 'ComparisonError';
}

/**
 * Compares two versions of an API. Pure and deterministic: the result is a function of the arguments, and its
 * order does not depend on the order in which the documents list their contents.
 */
export function compareDocuments(
  oldDocument: ApiDocument,
  newDocument: ApiDocument,
  options: CompareOptions,
): ComparisonReport {
  if (oldDocument.format !== newDocument.format) {
    throw new ComparisonError(
      `Versions in different formats cannot be compared: the old one was read as ${oldDocument.format}, the new one as ${newDocument.format}.`,
    );
  }
  const ruleSet = options.rules instanceof RuleSet ? options.rules : new RuleSet(options.rules);
  const policy = options.policy ?? { name: 'default' };
  const riskConfig = resolveRiskConfig(options.risk);
  const diff = diffDocuments(oldDocument, newDocument, options);
  const oldIndex = new DocumentIndex(oldDocument);
  const newIndex = new DocumentIndex(newDocument);

  const facts: ChangeFact[] = [...diff.facts];
  for (const detector of options.detectors ?? []) {
    for (const fact of detector.detect({ old: oldIndex, new: newIndex, facts: diff.facts })) {
      facts.push({ ...fact, origins: [] });
    }
  }

  const labels = new Map([...oldIndex.operations, ...newIndex.operations].map(([id, op]) => [id, op.label]));
  const groups = new Map<
    string,
    { fact: ChangeFact; assessment: Assessment; category?: Category; usages: OperationUsage[] }[]
  >();
  for (const fact of facts) {
    const usages = diff.usagesOf(fact);
    const context = { format: newDocument.format, old: oldIndex, new: newIndex, usages };
    const rule = ruleSet.select(fact, context);
    const assessment = assess(rule, fact, context, policy);
    if (!assessment) continue;
    const id = fingerprint(fact);
    const entry = { fact, assessment, usages, ...(rule.category && { category: rule.category }) };
    const group = groups.get(id);
    if (group) group.push(entry);
    else groups.set(id, [entry]);
  }

  const changes: Change[] = [];
  for (const [id, entries] of groups) {
    entries.sort(
      (a, b) =>
        compareClassifications(a.assessment, b.assessment) ||
        compareStrings(a.fact.direction ?? '', b.fact.direction ?? ''),
    );
    const { fact, assessment, category } = entries[0]!;
    const directions = [...new Set(entries.flatMap((e) => e.fact.direction ?? []))].sort(
      compareStrings,
    ) as Direction[];
    const usages = entries.flatMap((e) => e.usages);
    const change: Change = {
      id,
      code: fact.code,
      ruleId: assessment.ruleId,
      compatibility: assessment.compatibility,
      severity: assessment.severity,
      category: category ?? categorise(fact, usages),
      title: '',
      explanation: assessment.explanation,
      location: fact.location,
      path: formatLocation(fact.location),
      directions,
      assessments: entries.map((e) => e.assessment),
      details: fact.details,
      sources: fact.sources,
      affectedOperations: affectedOperations(entries, labels),
      risk: { score: 0, factors: [] },
      annotations: [],
    };
    if (assessment.suggestion !== undefined) change.suggestion = assessment.suggestion;
    if (fact.before !== undefined) change.before = fact.before;
    if (fact.after !== undefined) change.after = fact.after;
    change.title = describeChange(change);
    applyPolicyRules(change, policy);
    changes.push(change);
  }

  const notices = [
    ...unknownRules(ruleSet, policy, [...(options.ignore ?? []), ...(options.annotations ?? [])]),
    ...applyIgnoreRules(changes, options.ignore ?? [], options.now ?? new Date()),
  ];
  for (const change of changes) {
    for (const { match, ...annotation } of options.annotations ?? []) {
      if (matchesChange(match, change)) change.annotations.push(annotation);
    }
    change.risk = scoreChange(change, riskConfig);
  }
  changes.sort(compareChanges);

  const risk = assessRisk(changes, riskConfig);
  const violations = evaluateThresholds(changes, risk, options.thresholds ?? DEFAULT_THRESHOLDS);
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    old: summariseDocument(oldDocument),
    new: summariseDocument(newDocument),
    policy: policy.name,
    passed: violations.length === 0,
    violations,
    summary: summarise(changes, oldIndex, newIndex),
    risk,
    version: adviseVersion(changes, oldDocument.info.version, newDocument.info.version),
    changes,
    notices,
  };
}

/** Identity of a change. Direction is excluded: one edit to a shared type is one change. */
function fingerprint(fact: ChangeFact): string {
  const { scope, owner, section, name, parameterIn, status, mediaType, path } = fact.location;
  return hash64(
    canonicalJson([
      fact.code,
      [scope, owner, section ?? '', name ?? '', parameterIn ?? '', status ?? '', mediaType ?? '', path],
      fact.before ?? null,
      fact.after ?? null,
    ]),
  );
}

function applyPolicyRules(change: Change, policy: Policy): void {
  for (const rule of policy.customRules ?? []) {
    if (!matchesChange(rule.match, change)) continue;
    const compatibility = rule.set.compatibility ?? change.compatibility;
    const severity = rule.set.severity ?? defaultSeverity(change, compatibility);
    if (compatibility === change.compatibility && severity === change.severity) continue;
    for (const op of change.affectedOperations) {
      if (op.compatibility === change.compatibility) op.compatibility = compatibility;
    }
    change.compatibility = compatibility;
    change.severity = severity;
    change.explanation = `${change.explanation} Reclassified by custom rule "${rule.id}": ${rule.reason}`;
    const worst = change.assessments[0]!;
    change.assessments = [
      { ...worst, compatibility, severity, overriddenBy: `custom rule "${rule.id}"` },
      ...change.assessments.slice(1),
    ];
  }
}

/** A misspelt rule id would otherwise silently have no effect. */
function unknownRules(
  { rules }: RuleSet,
  policy: Policy,
  exceptions: readonly { match: ChangeMatcher }[],
): string[] {
  const custom = policy.customRules ?? [];
  const known = [...rules, UNCLASSIFIED_RULE, ...custom].map((r) => r.id);
  const used = [...custom, ...exceptions].flatMap(({ match }) => match.rule ?? []);
  const unknown = new Set(
    [...Object.keys(policy.rules ?? {}), ...used].filter((name) => !known.some((id) => globMatch(name, id))),
  );
  return [...unknown].map((name) => {
    const similar = known
      .map((id) => ({ id, score: Math.max(nameSimilarity(name, id), spellingSimilarity(name, id)) }))
      .sort((a, b) => b.score - a.score || compareStrings(a.id, b.id))[0];
    const hint = similar && similar.score >= 0.5 ? ` Did you mean "${similar.id}"?` : '';
    return `There is no rule "${name}", so the settings for it have no effect.${hint}`;
  });
}

function applyIgnoreRules(changes: readonly Change[], rules: readonly IgnoreRule[], now: Date): string[] {
  const notices: string[] = [];
  rules.forEach(({ match, ...suppression }, index) => {
    const name = `Ignore rule ${index + 1} ("${suppression.reason}")`;
    const matched = changes.filter((change) => matchesChange(match, change, 'all'));
    if (suppression.expires !== undefined && hasExpired(suppression.expires, now)) {
      // Kept as a notice even when nothing matches: the entry is dead weight either way.
      notices.push(`${name} expired on ${suppression.expires} and no longer applies.`);
      return;
    }
    if (matched.length === 0) notices.push(`${name} does not match any change.`);
    for (const change of matched) change.suppression ??= suppression;
  });
  return notices;
}

/** A date without a time is valid until the end of that day, UTC. An unreadable date counts as expired. */
function hasExpired(expires: string, now: Date): boolean {
  const end = /^\d{4}-\d{2}-\d{2}$/.test(expires) ? `${expires}T23:59:59.999Z` : expires;
  const time = Date.parse(end);
  return Number.isNaN(time) || time < now.getTime();
}

function categorise(fact: ChangeFact, usages: readonly OperationUsage[]): Category {
  const { code, location } = fact;
  if (/deprecated$/.test(code)) return 'deprecation';
  if (code.startsWith('documentation.')) return 'documentation';
  if (code.startsWith('operation.')) return 'endpoint';
  if (code.startsWith('security')) return 'security';
  if (code.startsWith('server.')) return 'server';
  if (code.startsWith('api.')) return 'metadata';
  if (location.scope === 'type') {
    return usages.length > 0 && usages.every((u) => isErrorUsage(u.usage)) ? 'error' : 'schema';
  }
  switch (location.section) {
    case 'parameter':
      return 'parameter';
    case 'request':
      return 'request';
    case 'response':
    case 'response-header':
      return isErrorUsage(`response ${location.status}`) ? 'error' : 'response';
    default:
      return 'metadata';
  }
}

function isErrorUsage(usage: string): boolean {
  return /^response ([45](\d\d|XX)|default)$/i.test(usage);
}

/** @param entries Sorted worst first, so the first entry that reaches an operation decides its verdict. */
function affectedOperations(
  entries: readonly { assessment: Assessment; usages: readonly OperationUsage[] }[],
  labels: Map<string, string>,
): AffectedOperation[] {
  const byId = new Map<string, { usages: Set<string>; compatibility: Compatibility }>();
  for (const { assessment, usages } of entries) {
    for (const { operation, usage } of usages) {
      const known = byId.get(operation);
      if (known) known.usages.add(usage);
      else byId.set(operation, { usages: new Set([usage]), compatibility: assessment.compatibility });
    }
  }
  return [...byId]
    .map(([id, { usages, compatibility }]) => ({
      id,
      label: labels.get(id) ?? id,
      usages: [...usages].sort(compareStrings),
      compatibility,
    }))
    .sort(
      (a, b) =>
        COMPATIBILITIES.indexOf(a.compatibility) - COMPATIBILITIES.indexOf(b.compatibility) ||
        compareStrings(a.label, b.label) ||
        compareStrings(a.id, b.id),
    );
}

/** Worst first; ties are broken by content so that the order is reproducible. */
function compareChanges(a: Change, b: Change): number {
  return (
    Number(a.suppression !== undefined) - Number(b.suppression !== undefined) ||
    compareClassifications(a, b) ||
    b.risk.score - a.risk.score ||
    compareStrings(a.path, b.path) ||
    compareStrings(a.code, b.code) ||
    compareStrings(a.id, b.id)
  );
}

function summariseDocument(document: ApiDocument): DocumentSummary {
  return {
    title: document.info.title,
    version: document.info.version,
    format: document.format,
    formatVersion: document.formatVersion,
    operations: document.operations.length,
    types: document.types.length,
    diagnostics: document.diagnostics,
  };
}

function summarise(
  changes: readonly Change[],
  oldIndex: DocumentIndex,
  newIndex: DocumentIndex,
): ReportSummary {
  const zero = <K extends string>(keys: readonly K[]) =>
    Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;
  const summary: ReportSummary = {
    total: 0,
    compatibility: zero(COMPATIBILITIES),
    severity: zero(SEVERITIES),
    category: {},
    suppressed: 0,
    operations: { added: 0, removed: 0, renamed: 0, changed: 0, unchanged: 0 },
  };
  const touched = new Set<string>();
  const moved = new Set<string>();
  for (const change of changes) {
    if (change.code === 'operation.added') summary.operations.added++;
    else if (change.code === 'operation.removed') summary.operations.removed++;
    else if (change.code === 'operation.renamed') {
      summary.operations.renamed++;
      moved.add(change.location.owner);
    } else for (const op of change.affectedOperations) touched.add(op.id);
    if (change.suppression) {
      summary.suppressed++;
      continue;
    }
    summary.total++;
    summary.compatibility[change.compatibility]++;
    summary.severity[change.severity]++;
    summary.category[change.category] = (summary.category[change.category] ?? 0) + 1;
  }
  const kept = [...oldIndex.operations.keys()].filter((id) => newIndex.operations.has(id));
  summary.operations.changed = kept.filter((id) => touched.has(id)).length;
  summary.operations.unchanged = kept.length - summary.operations.changed;
  return summary;
}
