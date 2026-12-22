import type { Category, Compatibility, Severity } from './classification.js';
import { formatPath } from './facts.js';
import type { Direction } from './ir.js';
import { type Change, impactedOperations } from './report.js';
import { globMatch } from './util.js';

type OneOrMany<T> = T | readonly T[];

/** Selects changes. Every given field has to match; a list matches when any of its entries does. */
export interface ChangeMatcher {
  /** Change fingerprint. */
  id?: OneOrMany<string>;
  /** Rule id, glob allowed. */
  rule?: OneOrMany<string>;
  /** Change code, glob allowed. */
  code?: OneOrMany<string>;
  /** Operation label such as `GET /users/*`, glob allowed. */
  operation?: OneOrMany<string>;
  /** Name of the shared type the change belongs to, glob allowed. */
  type?: OneOrMany<string>;
  /** Path inside the schema such as `address.city`, glob allowed. */
  path?: OneOrMany<string>;
  category?: OneOrMany<Category>;
  compatibility?: OneOrMany<Compatibility>;
  severity?: OneOrMany<Severity>;
  direction?: OneOrMany<Direction>;
}

export const MATCHER_FIELDS = [
  'id',
  'rule',
  'code',
  'operation',
  'type',
  'path',
  'category',
  'compatibility',
  'severity',
  'direction',
] as const satisfies readonly (keyof ChangeMatcher)[];

const list = <T>(value: OneOrMany<T>): readonly T[] => (Array.isArray(value) ? value : [value as T]);

/**
 * @param coverage How `operation` treats a change in a shared type. `any` matches when one affected operation
 *   does. `all` requires every operation the change is not compatible for to match, which is what suppression
 *   uses: ignoring `GET /internal/*` must not hide the effect the same change has on `GET /public`.
 */
export function matchesChange(
  matcher: ChangeMatcher,
  change: Change,
  coverage: 'any' | 'all' = 'any',
): boolean {
  if (!MATCHER_FIELDS.some((field) => matcher[field] !== undefined)) return false;
  const glob = (patterns: OneOrMany<string> | undefined, value: string): boolean =>
    patterns === undefined || list(patterns).some((p) => globMatch(p, value));
  const equal = <T>(allowed: OneOrMany<T> | undefined, value: T): boolean =>
    allowed === undefined || list(allowed).includes(value);

  if (!equal(matcher.id, change.id)) return false;
  if (!glob(matcher.rule, change.ruleId)) return false;
  if (!glob(matcher.code, change.code)) return false;
  if (!equal(matcher.category, change.category)) return false;
  if (!equal(matcher.compatibility, change.compatibility)) return false;
  if (!equal(matcher.severity, change.severity)) return false;
  if (
    matcher.direction !== undefined &&
    !list(matcher.direction).some((d) => change.directions.includes(d))
  ) {
    return false;
  }
  if (
    matcher.type !== undefined &&
    !(change.location.scope === 'type' && glob(matcher.type, change.location.owner))
  ) {
    return false;
  }
  // Dots separate path segments the way slashes separate URL segments.
  if (
    matcher.path !== undefined &&
    !list(matcher.path).some((p) =>
      globMatch(p.replaceAll('.', '/'), formatPath(change.location.path).replaceAll('.', '/')),
    )
  ) {
    return false;
  }
  if (matcher.operation === undefined) return true;
  const labels =
    change.location.scope === 'operation'
      ? [change.location.label]
      : (coverage === 'all' ? impactedOperations(change) : change.affectedOperations).map((op) => op.label);
  if (labels.length === 0) return false;
  const matches = (label: string): boolean => glob(matcher.operation, label);
  return coverage === 'all' ? labels.every(matches) : labels.some(matches);
}
