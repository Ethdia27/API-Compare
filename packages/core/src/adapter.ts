import type { ApiDocument, Diagnostic, Direction } from './ir.js';
import type { Detector, Policy, Rule } from './rules.js';

/** A specification in its source form. */
export interface SpecSource {
  /** File path or URL. Used for format detection, for resolving relative references and in messages. */
  uri?: string;
  content: string;
}

export interface ParseContext {
  /**
   * Loads another document a specification refers to. Adapters never perform I/O themselves; without this
   * function, external references are reported as errors. Hosts decide what may be loaded.
   */
  loadExternal?: (uri: string) => Promise<SpecSource>;
  /** Directories that imports are resolved against, in order (protobuf). The entry file's ancestors are tried last. */
  importRoots?: string[];
  /** Assumed data flow for standalone schemas. Defaults to both directions. */
  schemaDirections?: Direction[];
}

/** Converts one specification format into the intermediate representation. */
export interface FormatAdapter {
  id: string;
  name: string;
  /** File extensions including the dot, used to break ties in detection. */
  extensions: string[];
  /** Confidence from 0 (not this format) to 1 (certain). Must be cheap and must not throw. */
  detect(source: SpecSource): number;
  /** Throws {@link SpecParseError} when no usable document can be produced. */
  parse(source: SpecSource, context: ParseContext): Promise<ApiDocument>;
}

/** Everything a plugin can contribute. */
export interface ApiComparePlugin {
  name: string;
  version?: string;
  adapters?: FormatAdapter[];
  /** Consulted before the built-in rules, so a plugin can take over individual codes. */
  rules?: Rule[];
  detectors?: Detector[];
  /** Policies that can be selected by name. */
  policies?: Policy[];
}

export function definePlugin(plugin: ApiComparePlugin): ApiComparePlugin {
  return plugin;
}

/** The input is not a valid specification. Carries every problem found, not just the first. */
export class SpecParseError extends Error {
  override readonly name = 'SpecParseError';

  constructor(
    message: string,
    readonly diagnostics: Diagnostic[] = [],
    readonly uri?: string,
  ) {
    super(message);
  }
}
