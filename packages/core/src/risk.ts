import type { Compatibility, Severity } from './classification.js';
import { type ChangeMatcher, matchesChange } from './matcher.js';
import {
  type Change,
  type ChangeRisk,
  impactedOperations,
  type RiskAssessment,
  type RiskFactorScore,
  type RiskLevel,
} from './report.js';
import { compareStrings, plural } from './util.js';

/** Adds (or subtracts) points for every change it matches. */
export interface RiskFactor {
  id: string;
  points: number;
  /** Shown next to the points in reports. */
  reason: string;
  match: ChangeMatcher;
  /** Further condition on the change's details, compared by equality. */
  details?: Record<string, string | number | boolean>;
}

export interface RiskConfig {
  /** Starting points by classification. */
  base: Record<Compatibility, Record<Severity, number>>;
  factors: RiskFactor[];
  /** Points for the number of affected operations: `perDoubling * log2(count)`, at most `max`. */
  blastRadius: { perDoubling: number; max: number };
  /** Weight of each further change relative to the previous one when changes are combined. 0 to below 1. */
  decay: number;
  /** Lowest score of each level. */
  levels: { medium: number; high: number; critical: number };
}

const REMOVED_ENDPOINT = ['operation.removed', 'operation.renamed'];
const MANDATORY = ['property.became-required', 'parameter.became-required', 'request.became-required'];

export const DEFAULT_RISK_CONFIG: RiskConfig = {
  base: {
    breaking: { critical: 40, high: 30, medium: 20, low: 10, info: 5 },
    risky: { critical: 20, high: 15, medium: 10, low: 5, info: 2 },
    behavioural: { critical: 15, high: 10, medium: 6, low: 3, info: 1 },
    compatible: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
  },
  factors: [
    {
      id: 'endpoint-removed',
      points: 30,
      reason: 'an endpoint is no longer available under its old name',
      match: { code: REMOVED_ENDPOINT },
    },
    {
      id: 'input-became-mandatory',
      points: 20,
      reason: 'requests that used to be valid now lack a mandatory input',
      match: { code: MANDATORY, direction: 'input' },
    },
    {
      id: 'mandatory-input-added',
      points: 20,
      reason: 'a new mandatory input has to be sent by every client',
      match: { code: ['property.added', 'parameter.added', 'request.added'], direction: 'input' },
      details: { required: true },
    },
    {
      id: 'response-field-removed',
      points: 15,
      reason: 'a field clients may read has disappeared',
      match: { code: ['property.removed', 'property.access.restricted'], direction: 'output' },
    },
    {
      id: 'type-changed',
      points: 15,
      reason: 'a data type changed',
      match: { code: ['type.changed', 'type.encoding.changed', 'type.reference.changed'] },
    },
    {
      id: 'authentication-changed',
      points: 20,
      reason: 'authentication or permission requirements changed',
      match: { category: 'security' },
    },
    {
      id: 'enum-value-removed',
      points: 10,
      reason: 'an enum value was removed',
      match: { code: 'enum.value.removed' },
    },
    {
      id: 'deprecated-first',
      points: -15,
      reason: 'the removed element had been marked as deprecated beforehand',
      match: { code: ['*.removed', '*.*.removed'] },
      details: { deprecated: true },
    },
  ],
  blastRadius: { perDoubling: 4, max: 20 },
  decay: 0.5,
  levels: { medium: 20, high: 45, critical: 75 },
};

/** A partial configuration as written by users. `factors` replaces built-in factors with the same id. */
export interface RiskOverrides {
  base?: Partial<Record<Compatibility, Partial<Record<Severity, number>>>>;
  factors?: RiskFactor[];
  /** Points for built-in factors by id. Zero disables a factor. */
  points?: Record<string, number>;
  blastRadius?: Partial<RiskConfig['blastRadius']>;
  decay?: number;
  levels?: Partial<RiskConfig['levels']>;
}

export function resolveRiskConfig(overrides: RiskOverrides = {}): RiskConfig {
  const defaults = DEFAULT_RISK_CONFIG;
  const custom = new Map((overrides.factors ?? []).map((f) => [f.id, f]));
  const points = overrides.points ?? {};
  const factors = [
    ...defaults.factors.map((f) => custom.get(f.id) ?? f),
    ...(overrides.factors ?? []).filter((f) => !defaults.factors.some((d) => d.id === f.id)),
  ].map((f) => (Object.hasOwn(points, f.id) ? { ...f, points: points[f.id]! } : f));
  const base = Object.fromEntries(
    Object.entries(defaults.base).map(([k, v]) => [k, { ...v, ...overrides.base?.[k as Compatibility] }]),
  ) as RiskConfig['base'];
  return {
    base,
    factors,
    blastRadius: { ...defaults.blastRadius, ...overrides.blastRadius },
    decay: Math.min(0.99, Math.max(0, overrides.decay ?? defaults.decay)),
    levels: { ...defaults.levels, ...overrides.levels },
  };
}

export function scoreChange(change: Change, config: RiskConfig): ChangeRisk {
  if (change.compatibility === 'compatible') return { score: 0, factors: [] };
  const factors: RiskFactorScore[] = [
    {
      factor: 'classification',
      points: config.base[change.compatibility][change.severity],
      reason: `${change.compatibility} change of ${change.severity} severity`,
    },
  ];
  for (const factor of config.factors) {
    if (factor.points === 0 || !matchesChange(factor.match, change)) continue;
    const details = Object.entries(factor.details ?? {});
    if (details.some(([key, value]) => change.details[key] !== value)) continue;
    factors.push({ factor: factor.id, points: factor.points, reason: factor.reason });
  }
  const affected = impactedOperations(change).length;
  if (affected > 1) {
    const points = Math.min(
      config.blastRadius.max,
      Math.round(config.blastRadius.perDoubling * Math.log2(affected)),
    );
    if (points > 0)
      factors.push({ factor: 'blast-radius', points, reason: `affects ${affected} operations` });
  }
  const sum = factors.reduce((total, f) => total + f.points, 0);
  return { score: Math.min(100, Math.max(0, sum)), factors };
}

/**
 * Combines the scores of all changes. The worst change counts in full and each further one is weighted by
 * `decay` once more, so a release with one severe break ranks above one with many cosmetic edits, while a pile
 * of breaks still adds up.
 */
export function assessRisk(changes: readonly Change[], config: RiskConfig): RiskAssessment {
  const scored = changes
    .filter((c) => c.suppression === undefined && c.risk.score > 0)
    .sort((a, b) => b.risk.score - a.risk.score || compareStrings(a.id, b.id));
  let weight = 1;
  let total = 0;
  const contributions: RiskAssessment['contributions'] = [];
  for (const change of scored) {
    const contribution = change.risk.score * weight;
    if (contribution < 0.05) break;
    total += contribution;
    contributions.push({
      changeId: change.id,
      title: change.title,
      path: change.path,
      score: change.risk.score,
      contribution: Math.round(contribution * 10) / 10,
    });
    weight *= config.decay;
  }
  const score = Math.min(100, Math.round(total));
  return {
    score,
    level: riskLevel(score, config),
    explanation: explain(scored, total, config),
    contributions,
  };
}

export function riskLevel(
  score: number,
  config: Pick<RiskConfig, 'levels'> = DEFAULT_RISK_CONFIG,
): RiskLevel {
  if (score <= 0) return 'none';
  if (score >= config.levels.critical) return 'critical';
  if (score >= config.levels.high) return 'high';
  return score >= config.levels.medium ? 'medium' : 'low';
}

function explain(scored: readonly Change[], total: number, config: RiskConfig): string {
  const worst = scored[0];
  if (!worst) return 'No change carries any risk under the current policy.';
  const lead = `The riskiest change scores ${worst.risk.score}: ${worst.title}.`;
  if (scored.length === 1) return lead;
  const others = scored.length - 1;
  const rest = Math.round(total - worst.risk.score);
  const cap = total > 100 ? ' The total is capped at 100.' : '';
  return (
    `${lead} ${plural(others, 'further change')} ${others === 1 ? 'adds' : 'add'} ${rest}, ` +
    `each weighted at ${Math.round(config.decay * 100)}% of the one before.${cap}`
  );
}
