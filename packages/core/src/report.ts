import type { Category, Compatibility, Severity } from './classification.js';
import type { ChangeCode, ChangeLocation } from './facts.js';
import type { Diagnostic, Direction, JsonValue } from './ir.js';

export const REPORT_SCHEMA_VERSION = '1.0';

/** Verdict of one rule for one direction of data flow. */
export interface Assessment {
  ruleId: string;
  compatibility: Compatibility;
  severity: Severity;
  /** Why the change has this effect. */
  explanation: string;
  direction?: Direction;
  suggestion?: string;
  /** Set when a policy replaced the rule's own classification. */
  overriddenBy?: string;
}

export interface AffectedOperation {
  id: string;
  label: string;
  /** How the operation reaches the change, for example `request` or `response 200`. */
  usages: string[];
  /** Effect on this operation. A shared type can break one operation and leave another one unaffected. */
  compatibility: Compatibility;
}

export interface RiskFactorScore {
  factor: string;
  points: number;
  reason: string;
}

export interface ChangeRisk {
  /** 0 to 100. */
  score: number;
  factors: RiskFactorScore[];
}

export interface Suppression {
  reason: string;
  expires?: string;
  approvedBy?: string;
  link?: string;
}

export interface Annotation {
  note: string;
  author?: string;
  link?: string;
}

export interface Change {
  /** Stable fingerprint: the same change gets the same id in every run, on every machine. */
  id: string;
  code: ChangeCode;
  ruleId: string;
  compatibility: Compatibility;
  severity: Severity;
  category: Category;
  /** What changed, in one sentence. */
  title: string;
  /** Why it matters, from the worst assessment. */
  explanation: string;
  suggestion?: string;
  location: ChangeLocation;
  /** `location` rendered for people. */
  path: string;
  directions: Direction[];
  /** One entry per direction, so that a shared type shows its effect on requests and responses separately. */
  assessments: Assessment[];
  before?: JsonValue;
  after?: JsonValue;
  details: Record<string, JsonValue>;
  sources: { old?: string; new?: string };
  affectedOperations: AffectedOperation[];
  risk: ChangeRisk;
  suppression?: Suppression;
  annotations: Annotation[];
}

/** Operations on which the change has the effect that made it noteworthy. All of them for compatible changes. */
export function impactedOperations(
  change: Pick<Change, 'compatibility' | 'affectedOperations'>,
): AffectedOperation[] {
  if (change.compatibility === 'compatible') return change.affectedOperations;
  return change.affectedOperations.filter((op) => op.compatibility !== 'compatible');
}

export interface DocumentSummary {
  title: string;
  version: string;
  format: string;
  formatVersion: string;
  operations: number;
  types: number;
  diagnostics: Diagnostic[];
}

export type RiskLevel = 'none' | 'low' | 'medium' | 'high' | 'critical';

export interface RiskAssessment {
  score: number;
  level: RiskLevel;
  explanation: string;
  /** Largest contributors first. The contributions add up to the score before capping at 100. */
  contributions: { changeId: string; title: string; path: string; score: number; contribution: number }[];
}

export type SemverBump = 'major' | 'minor' | 'patch' | 'none';

export interface VersionAdvice {
  recommended: SemverBump;
  /** Difference between the declared versions when both are valid semantic versions. */
  declared?: SemverBump;
  /** Whether the declared bump is large enough. Absent when the versions cannot be compared. */
  sufficient?: boolean;
  explanation: string;
}

export interface GateViolation {
  threshold: string;
  limit: JsonValue;
  actual: JsonValue;
  message: string;
}

export interface ReportSummary {
  total: number;
  compatibility: Record<Compatibility, number>;
  severity: Record<Severity, number>;
  category: Partial<Record<Category, number>>;
  /** Changes matched by an ignore rule. They are listed but count towards nothing else. */
  suppressed: number;
  operations: { added: number; removed: number; renamed: number; changed: number; unchanged: number };
}

export interface ComparisonReport {
  schemaVersion: typeof REPORT_SCHEMA_VERSION;
  old: DocumentSummary;
  new: DocumentSummary;
  /** Name of the policy the verdict is based on. */
  policy: string;
  passed: boolean;
  violations: GateViolation[];
  summary: ReportSummary;
  risk: RiskAssessment;
  version: VersionAdvice;
  changes: Change[];
  /** Configuration problems such as expired or unused ignore rules. */
  notices: string[];
}
