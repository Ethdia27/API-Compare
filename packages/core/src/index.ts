export * from './adapter.js';
export * from './classification.js';
export { describeChange } from './describe.js';
export { type DiffOptions, type DiffResult, diffDocuments, type OperationUsage } from './diff/index.js';
export { nameSimilarity, nameTokens } from './diff/similarity.js';
export {
  collectReferences,
  DocumentIndex,
  forEachChildType,
  typeLabel,
} from './document-index.js';
export * from './engine.js';
export * from './facts.js';
export * from './gate.js';
export * from './impact.js';
export * from './ir.js';
export * from './matcher.js';
export * from './registry.js';
export * from './relations.js';
export * from './report.js';
export * from './risk.js';
export {
  assess,
  type Detector,
  mergePolicies,
  type Policy,
  type PolicyRule,
  type Rule,
  type RuleContext,
  type RuleOverride,
  RuleSet,
  sortRules,
  UNCLASSIFIED_RULE,
} from './rules.js';
export { adviseVersion } from './semver.js';
export * from './util.js';
export * from './validate.js';
export { VERSION } from './version.js';
export * from './workspace.js';
