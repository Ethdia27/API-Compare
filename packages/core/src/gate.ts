import { COMPATIBILITIES, type Compatibility, isAtLeast, type Severity } from './classification.js';
import type { Change, GateViolation, RiskAssessment } from './report.js';
import { plural } from './util.js';

/** Limits a comparison has to stay within. An absent limit is not enforced. */
export interface Thresholds {
  maxBreaking?: number;
  maxRisky?: number;
  maxBehavioural?: number;
  maxRiskScore?: number;
  /** Fails when any change that is not compatible reaches this severity. */
  failOnSeverity?: Severity;
}

export const DEFAULT_THRESHOLDS: Thresholds = { maxBreaking: 0 };

export function evaluateThresholds(
  changes: readonly Change[],
  risk: RiskAssessment,
  thresholds: Thresholds,
): GateViolation[] {
  const active = changes.filter((c) => c.suppression === undefined);
  const violations: GateViolation[] = [];
  const limits: [keyof Thresholds, Compatibility, number | undefined][] = [
    ['maxBreaking', 'breaking', thresholds.maxBreaking],
    ['maxRisky', 'risky', thresholds.maxRisky],
    ['maxBehavioural', 'behavioural', thresholds.maxBehavioural],
  ];
  for (const [threshold, compatibility, limit] of limits) {
    if (limit === undefined) continue;
    const actual = active.filter((c) => c.compatibility === compatibility).length;
    if (actual > limit) {
      violations.push({
        threshold,
        limit,
        actual,
        message: `${plural(actual, `${compatibility} change`)} found, ${limit === 0 ? 'none' : `at most ${limit}`} allowed.`,
      });
    }
  }
  if (thresholds.maxRiskScore !== undefined && risk.score > thresholds.maxRiskScore) {
    violations.push({
      threshold: 'maxRiskScore',
      limit: thresholds.maxRiskScore,
      actual: risk.score,
      message: `Risk score ${risk.score} exceeds the limit of ${thresholds.maxRiskScore}.`,
    });
  }
  const severity = thresholds.failOnSeverity;
  if (severity !== undefined) {
    const actual = active.filter(
      (c) => c.compatibility !== 'compatible' && isAtLeast(c.severity, severity),
    ).length;
    if (actual > 0) {
      violations.push({
        threshold: 'failOnSeverity',
        limit: severity,
        actual,
        message: `${plural(actual, 'change')} of ${severity} severity or worse found.`,
      });
    }
  }
  return violations;
}

/** Shorthand used by `--fail-on`: fail on this class of change and on everything worse. */
export function thresholdsFor(level: Compatibility | 'none'): Thresholds {
  if (level === 'none') return {};
  const index = COMPATIBILITIES.indexOf(level);
  return {
    maxBreaking: 0,
    ...(index >= 1 && { maxRisky: 0 }),
    ...(index >= 2 && { maxBehavioural: 0 }),
  };
}
