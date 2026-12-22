import { access, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  ApiCompare,
  ApiCompareClient,
  type ApiDocument,
  ApiError,
  appendIgnoreRule,
  CONFIG_FILES,
  compareStrings,
  createSourceLocator,
  DependencyGraph,
  ignoreRuleSchema,
  type LoadedSource,
  loadFile,
  loadFromGit,
  Project,
  plural,
  type RemoteComparison,
  type RemoteOrigin,
  type Rule,
  type ServiceConfig,
  type ServiceSources,
  sortRules,
} from '@apicompare/sdk';
import { EXIT, type Io, styleFor, table, UsageError } from './io.js';
import { emit, type OutputOptions, type VerdictOptions, verdictSettings } from './output.js';

export interface GlobalOptions {
  config?: string;
  color?: boolean;
}

interface SpecOptions extends GlobalOptions {
  specFormat?: string;
  importRoot?: string[];
  allowRemoteRefs?: boolean;
}

const loadProject = (options: GlobalOptions, io: Io): Promise<Project> =>
  Project.load({ cwd: io.cwd, ...(options.config !== undefined && { config: options.config }) });

/** Accepts a path, a URL, `git:<ref>:<path>` or `stored:<label>`. */
async function loadSpec(reference: string, project: Project, options: SpecOptions, io: Io) {
  const git = /^git:([^:]+):(.+)$/.exec(reference);
  if (!git && reference.startsWith('git:'))
    throw new UsageError(`Expected git:<ref>:<path>, got "${reference}".`);
  const fileOptions = {
    root: io.cwd,
    allowRemote: options.allowRemoteRefs ?? project.config.allowRemoteReferences ?? false,
    importRoots: options.importRoot,
  };
  const loaded: LoadedSource = git
    ? await loadFromGit(git[1]!, git[2]!, fileOptions)
    : await loadFile(reference, fileOptions);
  return project.api.bundle(loaded.source, {
    ...loaded.context,
    ...(options.specFormat !== undefined && { format: options.specFormat }),
  });
}

async function selectService(project: Project, name: string): Promise<ServiceConfig> {
  const service = (await project.services()).find((s) => s.name === name);
  if (!service) {
    const known = (await project.services()).map((s) => s.name).join(', ') || 'none';
    throw new UsageError(`Unknown service "${name}". Known services: ${known}.`);
  }
  return service;
}

// --- Comparison ---------------------------------------------------------------------------------------------

export async function diff(
  oldReference: string,
  newReference: string,
  options: SpecOptions & OutputOptions & VerdictOptions & { service?: string },
  io: Io,
): Promise<number> {
  const project = await loadProject(options, io);
  const service = options.service === undefined ? undefined : await selectService(project, options.service);
  const [before, after] = await Promise.all([
    loadSpec(oldReference, project, options, io),
    loadSpec(newReference, project, options, io),
  ]);
  const report = project.api.compareDocuments(
    before.document,
    after.document,
    project.settings(service, verdictSettings(options)),
  );
  const sources: ServiceSources = new Map([['', { old: before.bundle, new: after.bundle }]]);
  const locate = createSourceLocator(sources);
  return emit(report, options, io, (_, change) => locate('', change));
}

export async function check(
  services: string[],
  options: GlobalOptions & OutputOptions & VerdictOptions & { against?: string },
  io: Io,
): Promise<number> {
  const project = await loadConfigured(options, io);
  const { report, sources } = await project.check({
    services,
    settings: verdictSettings(options),
    ...(options.against !== undefined && { against: options.against }),
  });
  const code = await emit(report, options, io, createSourceLocator(sources));
  // A comparison that could not be made is an error, not a verdict.
  return report.services.some((s) => s.status === 'failed') ? EXIT.error : code;
}

async function loadConfigured(options: GlobalOptions, io: Io): Promise<Project> {
  const project = await loadProject(options, io);
  if (!project.config.services?.length) {
    throw new UsageError('No services are configured. Run "apicompare init" to create a configuration file.');
  }
  return project;
}

// --- Versions -----------------------------------------------------------------------------------------------

export async function baselineSave(
  names: string[],
  options: GlobalOptions & { label?: string; force?: boolean; use: boolean },
  io: Io,
): Promise<number> {
  const project = await loadConfigured(options, io);
  for (const service of await project.services(names)) {
    const { version, created } = await project.saveVersion(service, {
      baseline: options.use,
      ...(options.label !== undefined && { label: options.label }),
      ...(options.force && { force: true }),
    });
    io.out(`${service.name}: ${created ? 'saved' : 'unchanged'} ${version.label}\n`);
  }
  return EXIT.ok;
}

export async function baselineList(names: string[], options: GlobalOptions, io: Io): Promise<number> {
  const project = await loadConfigured(options, io);
  for (const service of await project.services(names)) {
    const { baseline, versions } = await project.store.list(service.name);
    io.out(`${service.name}\n`);
    if (versions.length === 0) io.out('  no stored versions\n');
    io.out(
      table(
        versions.map((v) => [
          v.label === baseline ? '*' : ' ',
          v.label,
          v.apiVersion || 'unversioned',
          v.savedAt.slice(0, 10),
          v.digest.slice(7, 19),
        ]),
      ),
    );
  }
  return EXIT.ok;
}

export async function baselineUse(
  name: string,
  label: string,
  options: GlobalOptions,
  io: Io,
): Promise<number> {
  const project = await loadConfigured(options, io);
  const service = await selectService(project, name);
  await project.store.setBaseline(service.name, label);
  io.out(`${service.name}: the baseline is now ${label}\n`);
  return EXIT.ok;
}

export async function baselineRemove(
  name: string,
  label: string,
  options: GlobalOptions,
  io: Io,
): Promise<number> {
  const project = await loadConfigured(options, io);
  const service = await selectService(project, name);
  await project.store.remove(service.name, label);
  io.out(`${service.name}: removed ${label}\n`);
  return EXIT.ok;
}

export async function history(
  name: string,
  options: GlobalOptions & { json?: boolean },
  io: Io,
): Promise<number> {
  const project = await loadConfigured(options, io);
  const service = await selectService(project, name);
  const entries = await project.history(service);
  if (options.json) {
    io.out(`${JSON.stringify(entries, null, 2)}\n`);
    return EXIT.ok;
  }
  if (entries.length === 0) {
    io.out('At least two stored versions are needed for a history.\n');
    return EXIT.ok;
  }
  const rows = entries.map(({ from, to, report }) => {
    const { breaking, risky, behavioural, compatible } = report.summary.compatibility;
    const cells = [
      `${from.label} → ${to.label}`,
      breaking,
      risky,
      behavioural,
      compatible,
      report.risk.score,
    ];
    return [...cells.map(String), report.version.recommended];
  });
  io.out(table([['versions', 'breaking', 'review', 'behaviour', 'compatible', 'risk', 'bump'], ...rows], ''));
  return EXIT.ok;
}

export async function accept(
  id: string,
  options: GlobalOptions & { reason: string; expires?: string; approvedBy?: string; link?: string },
  io: Io,
): Promise<number> {
  const project = await loadProject(options, io);
  if (!project.configFile)
    throw new UsageError('There is no configuration file. Run "apicompare init" first.');
  const { reason, expires, approvedBy, link } = options;
  const rule = ignoreRuleSchema.safeParse({ match: { id }, reason, expires, approvedBy, link });
  if (!rule.success)
    throw new UsageError(rule.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n'));
  await appendIgnoreRule(project.configFile, JSON.parse(JSON.stringify(rule.data)));
  io.out(`Added an ignore rule for ${id} to ${path.basename(project.configFile)}.\n`);
  return EXIT.ok;
}

/** The commit, branch and pull request, as far as the CI system tells. */
export function originFromEnvironment(env: Io['env']): RemoteOrigin {
  const pull = /^refs\/pull\/(\d+)\//.exec(env.GITHUB_REF ?? '')?.[1] ?? env.CI_MERGE_REQUEST_IID;
  const origin: RemoteOrigin = {
    commit: env.GITHUB_SHA ?? env.CI_COMMIT_SHA,
    branch: env.GITHUB_HEAD_REF || (env.GITHUB_REF_NAME ?? env.CI_COMMIT_REF_NAME),
    ...(pull !== undefined && { pullRequest: Number(pull) }),
    url: env.GITHUB_RUN_ID
      ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
      : env.CI_PIPELINE_URL,
  };
  return JSON.parse(JSON.stringify(origin));
}

const toSlug = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

export async function push(
  names: string[],
  options: GlobalOptions & {
    server?: string;
    label?: string;
    candidate?: boolean;
    create?: boolean;
    use: boolean;
  },
  io: Io,
): Promise<number> {
  const project = await loadConfigured(options, io);
  const url = options.server ?? io.env.APICOMPARE_SERVER ?? project.config.server;
  if (!url)
    throw new UsageError(
      'No server is known. Use --server, APICOMPARE_SERVER or "server" in the configuration.',
    );
  // Not an option: command lines end up in process lists and shell histories.
  const token = io.env.APICOMPARE_TOKEN;
  if (!token)
    throw new UsageError('Set the environment variable APICOMPARE_TOKEN to an access token of the server.');
  const client = new ApiCompareClient({ url, token });
  const origin = originFromEnvironment(io.env);
  let passed = true;
  for (const service of await project.services(names)) {
    const slug = service.project ?? toSlug(service.name);
    const { bundle } = await project.loadCurrent(service);
    if (options.create) {
      await client.project(slug).catch((error) => {
        if (!(error instanceof ApiError) || error.status !== 404) throw error;
        return client.createProject({ slug, name: service.name });
      });
    }
    let result: RemoteComparison | null;
    if (options.candidate) {
      result = await client.compare(slug, { spec: bundle, origin });
      passed &&= result.passed;
      io.out(`${service.name}: ${result.passed ? 'passed' : 'failed'}`);
    } else {
      const upload = await client.uploadVersion(slug, {
        spec: bundle,
        baseline: options.use,
        origin,
        ...(options.label !== undefined && { label: options.label }),
      });
      result = upload.comparison;
      io.out(`${service.name}: ${upload.created ? 'uploaded' : 'unchanged'} ${upload.version.label}`);
    }
    if (result) {
      const { counts, risk, old } = result;
      io.out(
        ` · ${counts.breaking} breaking, ${counts.risky} to review, risk ${risk.score}/100 compared with ${old}`,
      );
      io.out(`\n  ${url.replace(/\/+$/, '')}/projects/${slug}/comparisons/${result.id}`);
    }
    io.out('\n');
  }
  return passed ? EXIT.ok : EXIT.failed;
}

// --- Inspection ---------------------------------------------------------------------------------------------

export async function validate(references: string[], options: SpecOptions, io: Io): Promise<number> {
  const project = await loadProject(options, io);
  const style = styleFor(io, options.color);
  let ok = true;
  for (const reference of references) {
    try {
      const { document } = await loadSpec(reference, project, options, io);
      const errors = document.diagnostics.filter((d) => d.severity === 'error').length;
      if (errors > 0) ok = false;
      io.out(
        `${errors > 0 ? style.red('✖') : style.green('✔')} ${reference} ${style.dim(summary(document))}\n`,
      );
      for (const { severity, message, pointer, line } of document.diagnostics) {
        const where = pointer ?? (line === undefined ? '' : `line ${line}`);
        const paint = severity === 'error' ? style.red : style.yellow;
        io.out(`  ${paint(severity)} ${message}${where && style.dim(` (${where})`)}\n`);
      }
    } catch (error) {
      ok = false;
      io.out(`${style.red('✖')} ${reference}\n  ${(error as Error).message}\n`);
    }
  }
  return ok ? EXIT.ok : EXIT.failed;
}

const summary = (d: ApiDocument): string =>
  `${d.format} ${d.formatVersion} · ${d.info.title} ${d.info.version || 'unversioned'} · ` +
  `${d.operations.length} operations, ${d.types.length} types`;

export async function inspect(
  reference: string,
  options: SpecOptions & { json?: boolean },
  io: Io,
): Promise<number> {
  const project = await loadProject(options, io);
  const { document } = await loadSpec(reference, project, options, io);
  if (options.json) {
    io.out(`${JSON.stringify(document, null, 2)}\n`);
    return EXIT.ok;
  }
  io.out(`${summary(document)}\n\nOperations\n`);
  const operations = [...document.operations].sort((a, b) => compareStrings(a.label, b.label));
  io.out(table(operations.map((op) => [op.label, op.deprecated ? 'deprecated' : '', op.summary ?? ''])));
  const hotspots = new DependencyGraph(document).hotspots();
  if (hotspots.length > 0) {
    io.out('\nMost widely used types\n');
    io.out(table(hotspots.map(({ type, operations: n }) => [type, `${n} operation${n === 1 ? '' : 's'}`])));
  }
  return EXIT.ok;
}

export async function impact(
  reference: string,
  type: string,
  options: SpecOptions & { json?: boolean },
  io: Io,
): Promise<number> {
  const project = await loadProject(options, io);
  const { document } = await loadSpec(reference, project, options, io);
  if (!document.types.some((t) => t.name === type)) {
    const known = document.types.map((t) => t.name).sort(compareStrings);
    throw new UsageError(
      `Unknown type "${type}". Types: ${known.slice(0, 20).join(', ')}${known.length > 20 ? ', …' : ''}`,
    );
  }
  const result = new DependencyGraph(document).impactOf(type);
  if (options.json) {
    io.out(`${JSON.stringify(result, null, 2)}\n`);
    return EXIT.ok;
  }
  io.out(
    `${type} is used by ${plural(result.allDependents.length, 'type')} and ${plural(result.operations.length, 'operation')}.\n`,
  );
  if (result.directDependents.length > 0)
    io.out(`\nTypes that refer to it\n${table(result.directDependents.map((t) => [t]))}`);
  if (result.operations.length > 0) {
    io.out(`\nOperations\n${table(result.operations.map((op) => [op.label, op.usages.join(', ')]))}`);
  }
  return EXIT.ok;
}

export async function rules(
  id: string | undefined,
  options: GlobalOptions & { json?: boolean },
  io: Io,
): Promise<number> {
  const project = await loadProject(options, io);
  const all = sortRules(project.api.registry.rules.rules);
  const describe = (rule: Rule) => ({
    id: rule.id,
    compatibility: rule.compatibility,
    severity: rule.severity,
    ...(rule.direction && { direction: rule.direction }),
    ...(rule.formats && { formats: rule.formats }),
    codes: rule.codes,
    summary: rule.summary,
  });
  if (id === undefined) {
    if (options.json) io.out(`${JSON.stringify(all.map(describe), null, 2)}\n`);
    else
      io.out(
        table(
          all.map((r) => [r.id, r.compatibility, r.severity, r.summary]),
          '',
        ),
      );
    return EXIT.ok;
  }
  const rule = all.find((r) => r.id === id);
  if (!rule) throw new UsageError(`Unknown rule "${id}". Run "apicompare rules" for a list.`);
  if (options.json) {
    io.out(`${JSON.stringify(describe(rule), null, 2)}\n`);
    return EXIT.ok;
  }
  const lines = [rule.id, `  ${rule.summary}`, '', `  ${rule.compatibility}, ${rule.severity} severity`];
  if (rule.direction) lines.push(`  applies to ${rule.direction === 'input' ? 'requests' : 'responses'}`);
  if (rule.formats) lines.push(`  formats: ${rule.formats.join(', ')}`);
  // Explanations that depend on the change can only be shown for a concrete one.
  if (typeof rule.explanation === 'string') lines.push('', `  ${rule.explanation}`);
  if (typeof rule.suggestion === 'string') lines.push(`  → ${rule.suggestion}`);
  io.out(`${lines.join('\n')}\n`);
  return EXIT.ok;
}

export async function policies(options: GlobalOptions, io: Io): Promise<number> {
  const project = await loadProject(options, io);
  io.out(
    table(
      project.policies.map((p) => [p.name, p.description ?? '']),
      '',
    ),
  );
  return EXIT.ok;
}

// --- Setup --------------------------------------------------------------------------------------------------

const IGNORED_DIRECTORIES = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  'vendor',
  'target',
  'test',
  'tests',
]);

export async function init(options: { force?: boolean }, io: Io): Promise<number> {
  const file = path.join(io.cwd, CONFIG_FILES[0]);
  const exists = await access(file).then(
    () => true,
    () => false,
  );
  if (exists && !options.force)
    throw new UsageError(`${CONFIG_FILES[0]} exists already. Use --force to replace it.`);
  const found = await findSpecs(io.cwd);
  const names = new Map<string, number>();
  const services = found.map((spec) => {
    const base = path.posix.basename(spec).replace(/\.(openapi|asyncapi|schema)?\.?[a-z]+$/i, '');
    const generic = /^(openapi|swagger|asyncapi|schema|api|index)$/i.test(base);
    const parent = path.posix.basename(path.posix.dirname(spec));
    const name = generic && parent !== '.' && parent !== '' ? parent : base;
    const count = (names.get(name) ?? 0) + 1;
    names.set(name, count);
    return { name: count > 1 ? `${name}-${count}` : name, spec };
  });
  const text = configTemplate(services);
  await writeFile(file, text);
  io.out(`Created ${CONFIG_FILES[0]} with ${plural(services.length, 'service')}.\n`);
  io.out('Next: "apicompare baseline save" stores the current state, "apicompare check" compares with it.\n');
  return EXIT.ok;
}

async function findSpecs(root: string): Promise<string[]> {
  const api = new ApiCompare();
  const found: string[] = [];
  const queue = [''];
  let visited = 0;
  while (queue.length > 0 && visited++ < 5000 && found.length < 200) {
    const directory = queue.shift()!;
    const entries = await readdir(path.join(root, directory), { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => compareStrings(a.name, b.name))) {
      const relative = path.posix.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && !IGNORED_DIRECTORIES.has(entry.name)) queue.push(relative);
      } else if (
        /\.(json|ya?ml|graphqls?|gql|proto)$/i.test(entry.name) &&
        !entry.name.startsWith('apicompare.')
      ) {
        const content = await readFile(path.join(root, relative), 'utf8').catch(() => '');
        const score = Math.max(0, ...api.registry.adapters.map((a) => a.detect({ uri: relative, content })));
        // Lower scores mean that the file merely could be a schema, like any JSON object.
        if (score >= 0.8) found.push(relative);
      }
    }
  }
  return found;
}

function configTemplate(services: { name: string; spec: string }[]): string {
  const quote = (text: string): string => JSON.stringify(text);
  const list = services.length > 0 ? services : [{ name: 'my-api', spec: 'openapi.yaml' }];
  const text = `# Configuration of APICompare. Reference: docs/configuration.md in the APICompare repository.
version: 1

# standard, strict, lenient or protobuf-wire. "apicompare policies" explains them.
policy: standard

# What makes a check fail.
thresholds:
  maxBreaking: 0

services:
${list.map((s) => `  - name: ${quote(s.name)}\n    spec: ${quote(s.spec)}\n`).join('')}
# Accepted changes. "apicompare accept <change-id> --reason ..." adds entries here.
ignore: []
`;
  return text;
}

export async function configSchemaCommand(io: Io): Promise<number> {
  const { configJsonSchema } = await import('@apicompare/sdk');
  io.out(`${JSON.stringify(configJsonSchema(), null, 2)}\n`);
  return EXIT.ok;
}
