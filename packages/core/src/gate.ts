import { COMPATIBILITIES, type Compatibility, isAtLeast, type Severity } from './classification.js';
import type { Change, GateViolation, RiskAssessment } from './report.js';
import { plural } from './util.js';

/**
 * Limits a comparison has to stay within. An absent limit has its default, `null` lifts it. Adding one limit
 * therefore never loosens another by accident.
 */
export interface Thresholds {
  /** Default: 0 */
  maxBreaking?: number | null;
  maxRisky?: number | null;
  maxBehavioural?: number | null;
  maxRiskScore?: number | null;
  /** Fails when any change that is not compatible reaches this severity. */
  failOnSeverity?: Severity | null;
}

const DEFAULT_MAX_BREAKING = 0;

export function evaluateThresholds(
  changes: readonly Change[],
  risk: RiskAssessment,
  thresholds: Thresholds,
): GateViolation[] {
  const active = changes.filter((c) => c.suppression === undefined);
  const violations: GateViolation[] = [];
  const {
    maxBreaking = DEFAULT_MAX_BREAKING,
    maxRiskScore = null,
    failOnSeverity: severity = null,
  } = thresholds;
  const limits: [keyof Thresholds, Compatibility, number | null | undefined][] = [
    ['maxBreaking', 'breaking', maxBreaking],
    ['maxRisky', 'risky', thresholds.maxRisky],
    ['maxBehavioural', 'behavioural', thresholds.maxBehavioural],
  ];
  for (const [threshold, compatibility, limit] of limits) {
    if (limit === undefined || limit === null) continue;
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
  if (maxRiskScore !== null && risk.score > maxRiskScore) {
    violations.push({
      threshold: 'maxRiskScore',
      limit: maxRiskScore,
      actual: risk.score,
      message: `Risk score ${risk.score} exceeds the limit of ${maxRiskScore}.`,
    });
  }
  if (severity !== null) {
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

/**
 * Shorthand used by `--fail-on`: fail on this class of change and on everything worse. It states the complete
 * expectation, so it lifts the other limits. A limit on the risk score is kept unless nothing is to fail.
 */
export function thresholdsFor(level: Compatibility | 'none'): Thresholds {
  const limit = (kind: Compatibility): number | null =>
    level !== 'none' && COMPATIBILITIES.indexOf(kind) <= COMPATIBILITIES.indexOf(level) ? 0 : null;
  return {
    maxBreaking: limit('breaking'),
    maxRisky: limit('risky'),
    maxBehavioural: limit('behavioural'),
    failOnSeverity: null,
    ...(level === 'none' && { maxRiskScore: null }),
  };
}
