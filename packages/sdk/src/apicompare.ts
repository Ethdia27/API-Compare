import { asyncApiPlugin } from '@apicompare/asyncapi';
import {
  type AnnotationRule,
  type ApiComparePlugin,
  type ApiDocument,
  type CompareOptions,
  type ComparisonReport,
  compareDocuments,
  type FormatAdapter,
  type IgnoreRule,
  mergePolicies,
  type ParseContext,
  PluginRegistry,
  type Policy,
  plural,
  type RiskOverrides,
  SpecParseError,
  type SpecSource,
  type Thresholds,
} from '@apicompare/core';
import { graphqlPlugin } from '@apicompare/graphql';
import { jsonSchemaPlugin } from '@apicompare/json-schema';
import { openApiPlugin } from '@apicompare/openapi';
import { protobufPlugin } from '@apicompare/protobuf';
import { rulesPlugin } from '@apicompare/rules';
import { bundleContext, recordingContext, type SpecBundle } from './bundle.js';
import type { VerdictSettings } from './config.js';
import type { LoadedSource } from './files.js';

/** The plugins that make up a standard installation. */
export const builtinPlugins: readonly ApiComparePlugin[] = [
  rulesPlugin,
  jsonSchemaPlugin,
  openApiPlugin,
  asyncApiPlugin,
  graphqlPlugin,
  protobufPlugin,
];

export interface ApiCompareOptions {
  /** Added to the built-in plugins, with precedence over them. */
  plugins?: readonly ApiComparePlugin[];
  /** Set to `false` to start from an empty registry. */
  builtins?: boolean;
}

export interface ParseOptions extends ParseContext {
  /** Adapter id such as `openapi`. Detected from the content by default. */
  format?: string;
}

/** A specification: its text, a source with a name, a bundle, or a document that is already parsed. */
/** Text, text with a name, a complete bundle, the result of `loadFile` or `loadFromGit`, or a parsed document. */
export type SpecInput = string | SpecSource | SpecBundle | LoadedSource | ApiDocument;

export interface CompareSettings extends Omit<VerdictSettings, 'policy'> {
  /** Name of a registered policy, or a policy. Defaults to `standard`. */
  policy?: string | Policy | undefined;
  /** Reference date for expiring ignore rules. Defaults to today. */
  now?: Date;
}

export interface CompareInputOptions extends CompareSettings {
  parse?: ParseOptions;
}

/**
 * Entry point of the SDK. Instances hold only their plugins, so one can be shared by any number of concurrent
 * comparisons.
 */
export class ApiCompare {
  readonly registry: PluginRegistry;

  constructor({ plugins = [], builtins = true }: ApiCompareOptions = {}) {
    this.registry = new PluginRegistry();
    if (builtins) this.registry.register(...builtinPlugins);
    this.registry.register(...plugins);
  }

  async parse(input: SpecInput, options: ParseOptions = {}): Promise<ApiDocument> {
    if (isDocument(input)) return input;
    const { format, ...context } = options;
    if (typeof input === 'string') return this.run({ content: input }, format, context);
    if (isLoaded(input)) return this.run(input.source, format, { ...context, ...input.context });
    if (!isBundle(input)) return this.run(input, format, context);
    // What the bundle contains takes precedence. The caller's loader is not consulted: a bundle is complete.
    return this.run(input, input.format ?? format, { ...context, ...bundleContext(input) });
  }

  /** Parses a specification and collects every file it refers to. */
  async bundle(
    source: SpecSource & { uri: string },
    options: ParseOptions = {},
  ): Promise<{ document: ApiDocument; bundle: SpecBundle }> {
    const { format, ...context } = options;
    const files: Record<string, string> = {};
    const adapter = this.adapterFor(source, format);
    const document = await this.run(source, adapter.id, recordingContext(context, files));
    const bundle: SpecBundle = {
      uri: source.uri,
      content: source.content,
      files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))),
      format: adapter.id,
    };
    if (context.importRoots) bundle.importRoots = context.importRoots;
    return { document, bundle };
  }

  /** Parses both versions and compares them. */
  async compare(
    oldInput: SpecInput,
    newInput: SpecInput,
    options: CompareInputOptions = {},
  ): Promise<ComparisonReport> {
    const [oldDocument, newDocument] = await Promise.all([
      this.parse(oldInput, options.parse),
      this.parse(newInput, options.parse),
    ]);
    return this.compareDocuments(oldDocument, newDocument, options);
  }

  /** Synchronous and pure, for documents that are already parsed. */
  compareDocuments(
    oldDocument: ApiDocument,
    newDocument: ApiDocument,
    settings: CompareSettings = {},
  ): ComparisonReport {
    if (settings.strict) {
      for (const document of [oldDocument, newDocument]) assertNoErrors(document);
    }
    const options: CompareOptions = {
      rules: this.registry.rules,
      detectors: this.registry.detectors,
      policy: this.resolvePolicy(settings),
    };
    // Optional properties are declared as possibly `undefined` in configurations but not in the engine.
    if (settings.risk) options.risk = settings.risk as RiskOverrides;
    if (settings.thresholds) options.thresholds = settings.thresholds as Thresholds;
    if (settings.ignore) options.ignore = settings.ignore as IgnoreRule[];
    if (settings.annotations) options.annotations = settings.annotations as AnnotationRule[];
    if (settings.now) options.now = settings.now;
    if (settings.includeDocumentation) options.includeDocumentation = true;
    return compareDocuments(oldDocument, newDocument, options);
  }

  private resolvePolicy({ policy, rules, customRules }: CompareSettings): Policy {
    let base: Policy | undefined;
    if (typeof policy === 'object') base = policy;
    else if (policy !== undefined) base = this.registry.policy(policy);
    else base = this.registry.policies.find((p) => p.name === 'standard');
    const hasOverrides = Object.keys(rules ?? {}).length > 0 || (customRules ?? []).length > 0;
    if (!hasOverrides) return base ?? { name: 'default' };
    const custom = { name: 'custom', ...(rules && { rules }), ...(customRules && { customRules }) } as Policy;
    return mergePolicies(base, custom);
  }

  private adapterFor(source: SpecSource, format: string | undefined): FormatAdapter {
    return format === undefined ? this.registry.detect(source) : this.registry.adapter(format);
  }

  private run(source: SpecSource, format: string | undefined, context: ParseContext): Promise<ApiDocument> {
    const plain: SpecSource = { content: source.content };
    if (source.uri !== undefined) plain.uri = source.uri;
    return this.adapterFor(plain, format).parse(plain, context);
  }
}

function assertNoErrors(document: ApiDocument): void {
  const errors = document.diagnostics.filter((d) => d.severity === 'error');
  if (errors.length === 0) return;
  throw new SpecParseError(
    `${document.info.title || 'The specification'} ${document.info.version} contains ${plural(errors.length, 'error')}: ${errors[0]!.message}`,
    errors,
  );
}

const isDocument = (input: SpecInput): input is ApiDocument =>
  typeof input === 'object' && 'irVersion' in input;
const isLoaded = (input: Exclude<SpecInput, string | ApiDocument>): input is LoadedSource =>
  'source' in input;
const isBundle = (input: SpecSource | SpecBundle): input is SpecBundle => 'files' in input;

let shared: ApiCompare | undefined;

/** Compares two specifications with the built-in plugins. */
export function compareSpecs(
  oldInput: SpecInput,
  newInput: SpecInput,
  options: CompareInputOptions = {},
): Promise<ComparisonReport> {
  shared ??= new ApiCompare();
  return shared.compare(oldInput, newInput, options);
}
