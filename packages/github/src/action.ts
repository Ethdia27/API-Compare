import { execFile } from 'node:child_process';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { type ReportFormat, renderMarkdown, renderReport } from '@apicompare/reporters';
import {
  COMPATIBILITIES,
  type Compatibility,
  createSourceLocator,
  Project,
  type ServiceSources,
  thresholdsFor,
  type VerdictSettings,
  type WorkspaceReport,
} from '@apicompare/sdk';
import { GitHub } from './api.js';
import { annotationCommand, outputBlock } from './workflow.js';

const run = promisify(execFile);

/** GitHub shows at most ten annotations of each level per step. */
const MAX_ANNOTATIONS = 10;

export interface ActionIo {
  env: Record<string, string | undefined>;
  out(text: string): void;
  fetch?: typeof fetch;
}

interface Event {
  pull_request?: { number: number; base: { sha: string }; head: { repo?: { full_name?: string } | null } };
}

/** Runs the check as a GitHub Action. Returns the exit code of the step. */
export async function runAction(io: ActionIo): Promise<number> {
  try {
    return await execute(io);
  } catch (error) {
    io.out(annotationCommand({ level: 'error', title: 'APICompare', message: (error as Error).message }));
    return 1;
  }
}

async function execute(io: ActionIo): Promise<number> {
  const { env } = io;
  const input = (name: string): string | undefined =>
    env[`INPUT_${name.replaceAll(' ', '_').toUpperCase()}`]?.trim() || undefined;
  const flag = (name: string, fallback: boolean): boolean => {
    const value = input(name)?.toLowerCase();
    if (value === undefined) return fallback;
    if (value !== 'true' && value !== 'false') throw new Error(`The input "${name}" must be true or false.`);
    return value === 'true';
  };

  const workspace = env.GITHUB_WORKSPACE ?? process.cwd();
  const cwd = path.resolve(workspace, input('working-directory') ?? '.');
  const event = await readEvent(env.GITHUB_EVENT_PATH);
  const pull = event.pull_request;

  const spec = input('spec');
  let against = input('against');
  if (against === undefined && pull) {
    against = `git:${pull.base.sha}`;
    await ensureCommit(cwd, pull.base.sha);
  }
  if (spec !== undefined && against === undefined) {
    throw new Error('Outside of pull requests, "spec" needs "against" to know what to compare with.');
  }
  const project = await Project.load({
    cwd,
    ...(input('config') !== undefined && { config: input('config')! }),
    ...(spec !== undefined && {
      inline: { version: 1, services: [{ name: input('name') ?? path.posix.basename(spec), spec }] },
    }),
  });
  if (!project.config.services?.length) {
    throw new Error(
      'Nothing to compare. Add an apicompare.config.yaml with services, or set the input "spec".',
    );
  }
  const { report, sources } = await project.check({
    services: (input('services') ?? '').split(/[\s,]+/).filter(Boolean),
    settings: readSettings(input),
    ...(against !== undefined && { against }),
  });

  const locate = createSourceLocator(sources);
  // Paths in reports are relative to the project, GitHub expects them relative to the repository.
  const prefix = path.relative(workspace, project.root).split(path.sep).join('/');
  const inRepository = (uri: string): string => (prefix === '' ? uri : `${prefix}/${uri}`);
  const locateInRepository: typeof locate = (service, change) => {
    const found = locate(service, change);
    return found && { ...found, uri: inRepository(found.uri) };
  };

  if (flag('annotations', true)) annotate(report, sources, locateInRepository, io);
  const files: Record<string, string> = {};
  for (const format of ['html', 'json', 'sarif', 'junit', 'markdown'] as const satisfies ReportFormat[]) {
    const file = input(`report-${format}`);
    if (file === undefined) continue;
    const absolute = path.resolve(cwd, file);
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, renderReport(report, format, { locate: locateInRepository }));
    files[`report-${format}`] = absolute;
  }

  const runUrl = env.GITHUB_RUN_ID
    ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
    : undefined;
  if (env.GITHUB_STEP_SUMMARY) {
    // The limit of a step summary is 1 MiB, which leaves room for much longer tables than in a comment.
    await appendFile(env.GITHUB_STEP_SUMMARY, renderMarkdown(report, { maxLength: 900_000 }));
  }
  if (env.GITHUB_OUTPUT) await appendFile(env.GITHUB_OUTPUT, outputBlock({ ...outputs(report), ...files }));
  if (pull && flag('comment', true)) {
    await comment(io, input('token'), pull.number, input('comment-key') ?? 'default', report, runUrl);
  }

  io.out(renderReport(report, 'text'));
  return report.passed ? 0 : 1;
}

function readSettings(input: (name: string) => string | undefined): VerdictSettings {
  const settings: VerdictSettings = {};
  const policy = input('policy');
  if (policy !== undefined) settings.policy = policy;
  const failOn = input('fail-on');
  const maxRisk = input('max-risk');
  if (failOn !== undefined) {
    if (
      failOn !== 'none' &&
      (failOn === 'compatible' || !COMPATIBILITIES.includes(failOn as Compatibility))
    ) {
      throw new Error('The input "fail-on" must be breaking, risky, behavioural or none.');
    }
    settings.thresholds = {
      // Explicitly undefined values lift the limits of the configuration file.
      ...({ maxBreaking: undefined, maxRisky: undefined, maxBehavioural: undefined } as object),
      ...thresholdsFor(failOn as Compatibility | 'none'),
    };
  }
  if (maxRisk !== undefined) {
    const score = Number(maxRisk);
    if (!(score >= 0 && score <= 100)) throw new Error('The input "max-risk" must be between 0 and 100.');
    settings.thresholds = { ...settings.thresholds, maxRiskScore: score };
  }
  return settings;
}

async function readEvent(file: string | undefined): Promise<Event> {
  if (!file) return {};
  try {
    return JSON.parse(await readFile(file, 'utf8')) as Event;
  } catch {
    return {};
  }
}

/** `actions/checkout` fetches a single commit by default, so the base has to be loaded on demand. */
async function ensureCommit(cwd: string, sha: string): Promise<void> {
  if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new Error('The event contains no valid base commit.');
  const known = await run('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd }).then(
    () => true,
    () => false,
  );
  if (known) return;
  await run('git', ['fetch', '--no-tags', '--depth=1', 'origin', sha], { cwd, timeout: 120_000 }).catch(
    (error) => {
      const reason = String((error as { stderr?: string }).stderr ?? (error as Error).message).trim();
      throw new Error(`The base commit could not be fetched: ${reason}`);
    },
  );
}

function outputs(report: WorkspaceReport): Record<string, string> {
  const { compatibility, risk } = report.summary;
  return {
    passed: String(report.passed),
    breaking: String(compatibility.breaking),
    risky: String(compatibility.risky),
    behavioural: String(compatibility.behavioural),
    compatible: String(compatibility.compatible),
    'risk-score': String(risk.score),
    'risk-level': risk.level,
  };
}

function annotate(
  report: WorkspaceReport,
  sources: ServiceSources,
  locate: ReturnType<typeof createSourceLocator>,
  io: ActionIo,
): void {
  const used = { error: 0, warning: 0 };
  for (const service of report.services) {
    if (service.status === 'failed') {
      io.out(
        annotationCommand({ level: 'error', title: service.name, message: service.message ?? 'Failed.' }),
      );
      continue;
    }
    if (!sources.has(service.name)) continue;
    for (const change of service.report?.changes ?? []) {
      const level = ({ breaking: 'error', risky: 'warning' } as const)[change.compatibility as 'breaking'];
      if (!level || change.suppression || used[level] >= MAX_ANNOTATIONS) continue;
      used[level]++;
      const location = locate(service.name, change);
      const title = change.title.replaceAll('`', '');
      const message = `${change.explanation} [${change.ruleId}]`.replaceAll('`', '');
      io.out(annotationCommand({ level, title, message, file: location?.uri, line: location?.line }));
    }
  }
}

/** A missing comment must not fail the check: pull requests from forks only get a read-only token. */
async function comment(
  { env, out, fetch }: ActionIo,
  token: string | undefined,
  pullRequest: number,
  key: string,
  report: WorkspaceReport,
  reportUrl: string | undefined,
): Promise<void> {
  const warn = (message: string): void =>
    out(
      annotationCommand({
        level: 'notice',
        title: 'APICompare',
        message: `No comment was posted: ${message}`,
      }),
    );
  if (!token) return warn('no token was given.');
  try {
    const github = new GitHub({
      token,
      repository: env.GITHUB_REPOSITORY ?? '',
      ...(env.GITHUB_API_URL && { apiUrl: env.GITHUB_API_URL }),
      ...(fetch && { fetch }),
    });
    const body = renderMarkdown(report, reportUrl === undefined ? {} : { reportUrl });
    await github.upsertComment(pullRequest, key, body);
  } catch (error) {
    warn((error as Error).message);
  }
}
