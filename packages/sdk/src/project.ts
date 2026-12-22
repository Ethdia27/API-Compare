import { access, readdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  type ApiComparePlugin,
  type ApiDocument,
  type Change,
  type ComparisonReport,
  combineReports,
  compareStrings,
  globMatch,
  type Policy,
  type WorkspaceEntry,
  type WorkspaceReport,
} from '@apicompare/core';
import { createLocator } from '@apicompare/json-schema';
import { parse as parseYaml } from 'yaml';
import { ApiCompare, type CompareSettings } from './apicompare.js';
import type { SpecBundle } from './bundle.js';
import {
  type Config,
  ConfigError,
  type ConfigInput,
  mergeSettings,
  parseConfig,
  type ServiceConfig,
  type VerdictSettings,
} from './config.js';
import { type LoadedSource, loadFile, loadFromGit, SpecNotFoundError } from './files.js';
import { type SaveOptions, type StoredVersion, VersionStore } from './store.js';

export const CONFIG_FILES = [
  'apicompare.config.yaml',
  'apicompare.config.yml',
  'apicompare.config.json',
  'apicompare.config.mjs',
  'apicompare.config.js',
] as const;

const DEFAULT_STORE = '.apicompare';
const CONCURRENCY = 8;

export interface ProjectOptions {
  /** Where to start looking for a configuration file. */
  cwd?: string;
  /** Explicit configuration file. */
  config?: string;
  /** Configuration in place of a file, relative to `cwd`. */
  inline?: ConfigInput;
  /** Plugins in addition to those of the configuration file. */
  plugins?: readonly ApiComparePlugin[];
}

export interface CheckOptions {
  /** Names or globs. All services by default. */
  services?: readonly string[];
  /** Replaces the configured baseline of every service, in the same notation. */
  against?: string;
  /** Applied on top of the configuration. */
  settings?: VerdictSettings;
  now?: Date;
}

/** The text of the files that were compared, which is needed to translate pointers into line numbers. */
export type ServiceSources = Map<string, { old?: SpecBundle; new: SpecBundle }>;

export interface CheckResult {
  report: WorkspaceReport;
  sources: ServiceSources;
}

export interface HistoryEntry {
  from: StoredVersion;
  to: StoredVersion;
  report: ComparisonReport;
}

interface Loaded {
  document: ApiDocument;
  bundle: SpecBundle;
  origin: string;
}

/** A directory with a configuration file: its services, their baselines and the settings that apply to them. */
export class Project {
  readonly store: VersionStore;

  private constructor(
    readonly root: string,
    readonly config: Config,
    readonly api: ApiCompare,
    /** Absent when no configuration file was found and the defaults apply. */
    readonly configFile: string | undefined,
  ) {
    this.store = new VersionStore(path.resolve(root, config.store ?? DEFAULT_STORE));
  }

  static async load(options: ProjectOptions = {}): Promise<Project> {
    const cwd = path.resolve(options.cwd ?? '.');
    let file: string | undefined;
    if (options.config) file = path.resolve(cwd, options.config);
    else if (!options.inline) file = await findConfig(cwd);
    const root = file ? path.dirname(file) : cwd;
    const config = file ? await readConfig(file) : parseConfig(options.inline ?? { version: 1 });
    const plugins = await Promise.all((config.plugins ?? []).map((name) => loadPlugin(name, root)));
    const api = new ApiCompare({ plugins: [...plugins, ...(options.plugins ?? [])] });
    return new Project(root, config, api, file);
  }

  /** The configured services, with wildcards expanded. */
  async services(filter?: readonly string[]): Promise<ServiceConfig[]> {
    const services: ServiceConfig[] = [];
    for (const service of this.config.services ?? []) {
      if (!service.spec.includes('*')) {
        services.push(service);
        continue;
      }
      for (const { file, captured } of await expand(this.root, service.spec)) {
        services.push({ ...service, spec: file, name: service.name.replace('*', captured.join('-')) });
      }
    }
    const names = services.map((s) => s.name);
    const duplicate = names.find((name, i) => names.indexOf(name) !== i);
    if (duplicate)
      throw new ConfigError(`More than one specification belongs to the service "${duplicate}".`);
    for (const pattern of filter ?? []) {
      if (!names.some((name) => globMatch(pattern, name))) {
        throw new ConfigError(
          `No service matches "${pattern}". Known services: ${names.join(', ') || 'none'}.`,
        );
      }
    }
    return filter?.length ? services.filter((s) => filter.some((p) => globMatch(p, s.name))) : services;
  }

  /** The settings of the workspace, extended by those of a service and by explicit ones. */
  settings(service?: ServiceConfig, extra: VerdictSettings = {}): VerdictSettings {
    return mergeSettings(mergeSettings(this.config, service ?? {}), extra);
  }

  /** Compares every service with its baseline. Problems of one service do not stop the others. */
  async check(options: CheckOptions = {}): Promise<CheckResult> {
    const sources: ServiceSources = new Map();
    const services = await this.services(options.services);
    const entries = await mapLimited(services, CONCURRENCY, (service) =>
      this.checkService(service, options, sources),
    );
    return { report: combineReports(entries), sources };
  }

  /** Stores the current specification of a service. */
  async saveVersion(
    service: ServiceConfig,
    options: Omit<SaveOptions, 'apiVersion'> = {},
  ): Promise<{ version: StoredVersion; created: boolean }> {
    const { document, bundle } = await this.loadCurrent(service);
    return this.store.save(service.name, bundle, { ...options, apiVersion: document.info.version });
  }

  /** Compares each stored version with the one before it, oldest first. */
  async history(
    service: ServiceConfig,
    options: { settings?: VerdictSettings; now?: Date } = {},
  ): Promise<HistoryEntry[]> {
    const { versions } = await this.store.list(service.name);
    const settings = this.compareSettings(service, options);
    const entries: HistoryEntry[] = [];
    let previous: { version: StoredVersion; document: ApiDocument } | undefined;
    for (const version of versions) {
      const stored = (await this.store.load(service.name, version.label))!;
      const current = { version, document: await this.api.parse(stored.bundle) };
      if (previous) {
        const report = this.api.compareDocuments(previous.document, current.document, settings);
        entries.push({ from: previous.version, to: version, report });
      }
      previous = current;
    }
    return entries;
  }

  async loadCurrent(service: ServiceConfig): Promise<Loaded> {
    const source = await loadFile(service.spec, this.fileOptions(service));
    return this.read(service, source, service.spec);
  }

  /** Resolves a baseline reference. `undefined` means that there is nothing to compare with yet. */
  async loadBaseline(
    service: ServiceConfig,
    reference = service.baseline ?? 'stored',
  ): Promise<Loaded | undefined> {
    const stored = /^stored(?::(.+))?$/.exec(reference);
    if (stored) {
      const found = await this.store.load(service.name, stored[1]);
      if (!found) return undefined;
      const document = await this.api.parse(found.bundle);
      return { document, bundle: found.bundle, origin: `stored version ${found.version.label}` };
    }
    try {
      const git = /^git:([^:]+)(?::(.+))?$/.exec(reference);
      const source = git
        ? await loadFromGit(git[1]!, git[2] ?? service.spec, this.fileOptions(service))
        : await loadFile(reference, this.fileOptions(service));
      return await this.read(service, source, reference);
    } catch (error) {
      if (error instanceof SpecNotFoundError && reference.startsWith('git:')) return undefined;
      throw error;
    }
  }

  private async checkService(
    service: ServiceConfig,
    options: CheckOptions,
    sources: ServiceSources,
  ): Promise<WorkspaceEntry> {
    const entry: WorkspaceEntry = {
      name: service.name,
      status: 'compared',
      spec: service.spec,
      ...(service.dependsOn && { dependsOn: service.dependsOn as NonNullable<WorkspaceEntry['dependsOn']> }),
    };
    try {
      const current = await this.loadCurrent(service);
      const baseline = await this.loadBaseline(service, options.against ?? service.baseline);
      sources.set(service.name, { new: current.bundle, ...(baseline && { old: baseline.bundle }) });
      if (!baseline) return { ...entry, status: 'new', message: 'There is no baseline yet.' };
      const report = this.api.compareDocuments(
        baseline.document,
        current.document,
        this.compareSettings(service, options),
      );
      return { ...entry, baseline: baseline.origin, report };
    } catch (error) {
      return { ...entry, status: 'failed', message: (error as Error).message };
    }
  }

  private compareSettings(
    service: ServiceConfig,
    { settings, now }: Pick<CheckOptions, 'settings' | 'now'>,
  ): CompareSettings {
    return { ...this.settings(service, settings), ...(now && { now }) };
  }

  private fileOptions(service: ServiceConfig) {
    return {
      root: this.root,
      allowRemote: this.config.allowRemoteReferences ?? false,
      importRoots: service.importRoots,
    };
  }

  private async read(service: ServiceConfig, loaded: LoadedSource, origin: string): Promise<Loaded> {
    const { document, bundle } = await this.api.bundle(loaded.source, {
      ...loaded.context,
      ...(service.format !== undefined && { format: service.format }),
    });
    return { document, bundle, origin };
  }

  /** Every policy that can be selected by name. */
  get policies(): Policy[] {
    return this.api.registry.policies;
  }
}

/** Adds an entry to the ignore list of a YAML or JSON configuration and keeps comments intact. */
export async function appendIgnoreRule(
  file: string,
  rule: NonNullable<Config['ignore']>[number],
): Promise<void> {
  const text = await readFile(file, 'utf8');
  let updated: string;
  if (file.endsWith('.json')) {
    const config = JSON.parse(text) as { ignore?: unknown[] };
    updated = `${JSON.stringify({ ...config, ignore: [...(config.ignore ?? []), rule] }, null, 2)}\n`;
  } else if (/\.ya?ml$/.test(file)) {
    const { parseDocument, isSeq } = await import('yaml');
    const document = parseDocument(text);
    const list = document.get('ignore');
    if (isSeq(list)) {
      // `ignore: []` is written inline, which is no style for the entries that follow.
      if (list.items.length === 0) list.flow = false;
      list.add(document.createNode(rule));
    } else {
      document.set('ignore', document.createNode([rule]));
    }
    updated = document.toString();
  } else {
    throw new ConfigError(`${path.basename(file)} is a program. Add the ignore rule by hand.`);
  }
  parseConfig(parseYaml(updated), path.basename(file));
  await writeFile(file, updated);
}

/** Translates the source pointer of a change into a file and line of the new or, if removed, the old version. */
export function createSourceLocator(
  sources: ServiceSources,
): (service: string, change: Change) => { uri: string; line?: number; column?: number } | undefined {
  const locators = new Map<string, ReturnType<typeof createLocator>>();
  return (service, change) => {
    const entry = sources.get(service);
    if (!entry) return undefined;
    // A removed element has no line in the new version. The file is still the best place to point to.
    const pointer = change.sources.new;
    if (pointer === undefined) return { uri: entry.new.uri };
    const line = /^L(\d+)$/.exec(pointer);
    if (line) return { uri: entry.new.uri, line: Number(line[1]) };
    const hash = pointer.indexOf('#');
    const file = hash > 0 ? pointer.slice(0, hash) : '';
    const content = file === '' ? entry.new.content : entry.new.files[file];
    if (content === undefined || hash < 0) return { uri: entry.new.uri };
    const key = `${service}\0${file}`;
    let locate = locators.get(key);
    if (!locate) {
      locate = createLocator(content);
      locators.set(key, locate);
    }
    return { uri: file || entry.new.uri, ...locate(pointer.slice(hash + 1)) };
  };
}

async function findConfig(start: string): Promise<string | undefined> {
  for (let directory = start; ; directory = path.dirname(directory)) {
    for (const name of CONFIG_FILES) {
      const file = path.join(directory, name);
      if (await exists(file)) return file;
    }
    // A repository is the outermost place a configuration can apply to.
    if ((await exists(path.join(directory, '.git'))) || path.dirname(directory) === directory)
      return undefined;
  }
}

const exists = (file: string): Promise<boolean> =>
  access(file).then(
    () => true,
    () => false,
  );

async function readConfig(file: string): Promise<Config> {
  const name = path.basename(file);
  let content: unknown;
  try {
    if (/\.m?js$/.test(file)) {
      content = ((await import(pathToFileURL(file).href)) as { default?: unknown }).default;
    } else {
      const text = await readFile(file, 'utf8');
      content = file.endsWith('.json') ? JSON.parse(text) : parseYaml(text);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new ConfigError(`${file} does not exist.`);
    throw new ConfigError(`${name} could not be read: ${(error as Error).message}`);
  }
  return parseConfig(content, name);
}

async function loadPlugin(name: string, root: string): Promise<ApiComparePlugin> {
  let module: { default?: unknown; plugin?: unknown };
  try {
    const file = /^[./]/.test(name)
      ? path.resolve(root, name)
      : createRequire(path.join(root, 'noop.js')).resolve(name);
    module = await import(pathToFileURL(file).href);
  } catch (error) {
    throw new ConfigError(`The plugin "${name}" could not be loaded: ${(error as Error).message}`);
  }
  const exported = module.default ?? module.plugin;
  const plugin = typeof exported === 'function' ? exported() : exported;
  if (typeof plugin !== 'object' || plugin === null || typeof plugin.name !== 'string') {
    throw new ConfigError(`"${name}" does not export a plugin. Expected a default export with a "name".`);
  }
  return plugin as ApiComparePlugin;
}

/** Expands `*` within path segments. Returns matches in a stable order. */
async function expand(root: string, pattern: string): Promise<{ file: string; captured: string[] }[]> {
  const segments = path.posix.normalize(pattern).split('/');
  let found: { file: string; captured: string[] }[] = [{ file: '', captured: [] }];
  for (const [index, segment] of segments.entries()) {
    const isLast = index === segments.length - 1;
    const next: typeof found = [];
    for (const { file, captured } of found) {
      if (!segment.includes('*')) {
        next.push({ file: path.posix.join(file, segment), captured });
        continue;
      }
      const matcher = new RegExp(
        `^${segment
          .split('*')
          .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
          .join('([^/]*)')}$`,
      );
      const entries = await readdir(path.resolve(root, file), { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        const match = matcher.exec(entry.name);
        if (!match || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        if (isLast ? entry.isDirectory() : entry.isFile()) continue;
        next.push({ file: path.posix.join(file, entry.name), captured: [...captured, ...match.slice(1)] });
      }
    }
    found = next;
  }
  const present = await Promise.all(found.map(({ file }) => exists(path.resolve(root, file))));
  return found.filter((_, i) => present[i]).sort((a, b) => compareStrings(a.file, b.file));
}

async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
