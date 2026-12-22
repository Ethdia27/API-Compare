export * from '@apicompare/core';
export * from './apicompare.js';
export {
  bundleContext,
  bundleSchema,
  type SpecBundle,
} from './bundle.js';
export {
  ApiCompareClient,
  ApiError,
  type ClientOptions,
  type RemoteComparison,
  type RemoteOrigin,
  type RemoteProject,
  type RemoteVersion,
} from './client.js';
export {
  annotationSchema,
  type Config,
  ConfigError,
  type ConfigInput,
  configJsonSchema,
  configSchema,
  customRuleSchema,
  defineConfig,
  dependencySchema,
  ignoreRuleSchema,
  matcherSchema,
  mergeSettings,
  parseConfig,
  policySettingsShape,
  riskSchema,
  ruleOverridesSchema,
  type ServiceConfig,
  thresholdsSchema,
  type VerdictSettings,
} from './config.js';
export {
  type FileLoaderOptions,
  type LoadedSource,
  loadFile,
  loadFromGit,
  SpecNotFoundError,
} from './files.js';
export {
  appendIgnoreRule,
  type CheckOptions,
  type CheckResult,
  CONFIG_FILES,
  createSourceLocator,
  type HistoryEntry,
  Project,
  type ProjectOptions,
  type ServiceSources,
} from './project.js';
export {
  changeSchema,
  downstreamSchema,
  reportJsonSchema,
  reportSchema,
  workspaceReportSchema,
} from './report-schema.js';
export { digestOf, type SaveOptions, type StoredVersion, StoreError, VersionStore } from './store.js';
