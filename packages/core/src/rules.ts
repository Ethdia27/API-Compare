import type { Category, Classification, Compatibility, Severity } from './classification.js';
import type { OperationUsage } from './diff/index.js';
import type { DocumentIndex } from './document-index.js';
import type { ChangeCode, ChangeFact } from './facts.js';
import type { Direction } from './ir.js';
import type { ChangeMatcher } from './matcher.js';
import type { Assessment } from './report.js';
import { compareStrings, globMatch } from './util.js';

export interface RuleContext {
  format: string;
  old: DocumentIndex;
  new: DocumentIndex;
  /** Operations that can observe the change. */
  usages: OperationUsage[];
}

type Text = string | ((fact: ChangeFact, context: RuleContext) => string);

/**
 * Maps facts to a verdict. A rule has exactly one classification, which is what makes it possible to document,
 * override and disable each verdict by id. Situations that deserve different verdicts are different rules.
 */
export interface Rule {
  /** Kebab-case, unique, stable across releases. */
  id: string;
  codes: ChangeCode[];
  /** Restricts the rule to one direction of data flow. */
  direction?: Direction;
  /** Restricts the rule to certain formats. Format-specific rules win over general ones. */
  formats?: string[];
  /** Extra condition. Must be a pure function of its arguments. */
  when?: (fact: ChangeFact, context: RuleContext) => boolean;
  compatibility: Compatibility;
  severity: Severity;
  category?: Category;
  /** One line for the rule catalogue. */
  summary: string;
  /** Why the change has this effect on clients. */
  explanation: Text;
  suggestion?: Text;
}

/** Finds additional changes that need knowledge of the whole comparison. Provided by plugins. */
export interface Detector {
  id: string;
  detect(context: {
    old: DocumentIndex;
    new: DocumentIndex;
    facts: readonly ChangeFact[];
  }): Omit<ChangeFact, 'origins'>[];
}

export type RuleOverride = Compatibility | 'off' | Partial<Classification>;

/** Organisation-specific classification that applies to whatever a matcher selects. */
export interface PolicyRule {
  id: string;
  match: ChangeMatcher;
  set: Partial<Classification>;
  reason: string;
}

export interface Policy {
  name: string;
  description?: string;
  /** Overrides by rule id. Globs are allowed; an exact id wins over a glob, later globs over earlier ones. */
  rules?: Record<string, RuleOverride>;
  /** Applied in order after the overrides, each to the result of the previous one. */
  customRules?: PolicyRule[];
}

export const UNCLASSIFIED_RULE: Rule = {
  id: 'unclassified-change',
  codes: [],
  compatibility: 'risky',
  severity: 'medium',
  summary: 'A change that no active rule covers.',
  explanation: 'No active rule covers this kind of change, so its effect on clients is unknown.',
  suggestion: 'Review the change by hand, or add a rule for it.',
};

/** Selects the rule for a fact. Rules are pure, so the outcome depends only on the fact and the rule order. */
export class RuleSet {
  readonly rules: readonly Rule[];
  private readonly byCode = new Map<string, Rule[]>();

  constructor(rules: readonly Rule[]) {
    const ids = new Set<string>();
    for (const rule of rules) {
      if (ids.has(rule.id)) throw new Error(`Duplicate rule id "${rule.id}".`);
      ids.add(rule.id);
      for (const code of rule.codes) {
        const bucket = this.byCode.get(code);
        if (bucket) bucket.push(rule);
        else this.byCode.set(code, [rule]);
      }
    }
    // Stable sort: format-specific rules first, registration order otherwise.
    for (const bucket of this.byCode.values()) {
      bucket.sort((a, b) => Number(b.formats !== undefined) - Number(a.formats !== undefined));
    }
    this.rules = rules;
  }

  select(fact: ChangeFact, context: RuleContext): Rule {
    return (
      this.byCode
        .get(fact.code)
        ?.find(
          (rule) =>
            (rule.formats === undefined || rule.formats.includes(context.format)) &&
            (rule.direction === undefined || rule.direction === fact.direction) &&
            (rule.when === undefined || rule.when(fact, context)),
        ) ?? UNCLASSIFIED_RULE
    );
  }
}

/** Applies a rule and the policy's override for it. Returns `undefined` when the policy disables the rule. */
export function assess(
  rule: Rule,
  fact: ChangeFact,
  context: RuleContext,
  policy: Policy,
): Assessment | undefined {
  const text = (value: Text): string => (typeof value === 'function' ? value(fact, context) : value);
  const assessment: Assessment = {
    ruleId: rule.id,
    compatibility: rule.compatibility,
    severity: rule.severity,
    explanation: text(rule.explanation),
  };
  if (fact.direction) assessment.direction = fact.direction;
  if (rule.suggestion !== undefined) assessment.suggestion = text(rule.suggestion);

  const override = findOverride(policy, rule.id);
  if (override === undefined) return assessment;
  if (override === 'off') return undefined;
  const change: Partial<Classification> =
    typeof override === 'string' ? { compatibility: override } : override;
  const compatibility = change.compatibility ?? assessment.compatibility;
  const severity = change.severity ?? defaultSeverity(assessment, compatibility);
  if (compatibility !== assessment.compatibility || severity !== assessment.severity) {
    assessment.compatibility = compatibility;
    assessment.severity = severity;
    assessment.overriddenBy = `policy "${policy.name}"`;
  }
  return assessment;
}

function findOverride(policy: Policy, ruleId: string): RuleOverride | undefined {
  const overrides = policy.rules ?? {};
  if (Object.hasOwn(overrides, ruleId)) return overrides[ruleId];
  let result: RuleOverride | undefined;
  for (const [pattern, override] of Object.entries(overrides)) {
    if (pattern.includes('*') && globMatch(pattern, ruleId)) result = override;
  }
  return result;
}

/** Keeps severity plausible when only the compatibility is overridden. */
export function defaultSeverity(current: Classification, compatibility: Compatibility): Severity {
  if (compatibility === current.compatibility) return current.severity;
  if (compatibility === 'breaking') {
    return current.severity === 'low' || current.severity === 'info' ? 'medium' : current.severity;
  }
  if (compatibility === 'compatible') return 'info';
  return current.severity === 'critical' || current.severity === 'high' ? 'medium' : current.severity;
}

/** Layers policies: later ones override rules of earlier ones and append their custom rules. */
export function mergePolicies(...policies: (Policy | undefined)[]): Policy {
  const present = policies.filter((p): p is Policy => p !== undefined);
  return {
    name: present.map((p) => p.name).join(' + ') || 'default',
    rules: Object.assign({}, ...present.map((p) => p.rules ?? {})),
    customRules: present.flatMap((p) => p.customRules ?? []),
  };
}

export function sortRules(rules: readonly Rule[]): Rule[] {
  return [...rules].sort((a, b) => compareStrings(a.id, b.id));
}
