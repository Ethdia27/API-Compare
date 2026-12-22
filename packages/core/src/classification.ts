/**
 * - `breaking`     a correct existing client can fail.
 * - `risky`        whether clients fail depends on facts the specification does not state; a human should look.
 * - `behavioural`  nothing fails to parse, but the API may act differently.
 * - `compatible`   existing clients are unaffected.
 */
export const COMPATIBILITIES = ['breaking', 'risky', 'behavioural', 'compatible'] as const;
export type Compatibility = (typeof COMPATIBILITIES)[number];

export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'] as const;
export type Severity = (typeof SEVERITIES)[number];

export const CATEGORIES = [
  'endpoint',
  'parameter',
  'request',
  'response',
  'error',
  'schema',
  'security',
  'server',
  'deprecation',
  'documentation',
  'metadata',
] as const;
export type Category = (typeof CATEGORIES)[number];

export interface Classification {
  compatibility: Compatibility;
  severity: Severity;
}

/** Negative when `a` is worse than `b`. */
export function compareClassifications(a: Classification, b: Classification): number {
  return (
    COMPATIBILITIES.indexOf(a.compatibility) - COMPATIBILITIES.indexOf(b.compatibility) ||
    SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity)
  );
}

export function isAtLeast(severity: Severity, threshold: Severity): boolean {
  return SEVERITIES.indexOf(severity) <= SEVERITIES.indexOf(threshold);
}
