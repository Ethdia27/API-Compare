export * from '@apicompare/core';
export * from './apicompare.js';
export {
  bundleContext,
  bundleSchema,
  type SpecBundle,
} from './bundle.js';
export {
  annotationSchema,
  type Config,
  ConfigError,
  type ConfigInput,
  configJsonSchema,
  configSchema,
  customRuleSchema,
  defineConfig,
  ignoreRuleSchema,
  matcherSchema,
  mergeSettings,
  parseConfig,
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
export { digestOf, type SaveOptions, type StoredVersion, StoreError, VersionStore } from './store.js';
