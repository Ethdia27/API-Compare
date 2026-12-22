import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type AnyReport,
  type Locate,
  REPORT_FORMATS,
  type ReportFormat,
  renderReport,
} from '@apicompare/reporters';
import { COMPATIBILITIES, type Compatibility, thresholdsFor, type VerdictSettings } from '@apicompare/sdk';
import { type Command, InvalidArgumentError, Option } from 'commander';
import { EXIT, type Io, styleFor, UsageError } from './io.js';

export interface OutputOptions {
  format?: ReportFormat;
  output?: string;
  report?: { format: ReportFormat; file: string }[];
  verbose?: boolean;
  color?: boolean;
  quiet?: boolean;
}

export interface VerdictOptions {
  policy?: string;
  failOn?: Compatibility | 'none';
  maxRisk?: number;
  includeDocs?: boolean;
  strict?: boolean;
}

const EXTENSIONS: Record<string, ReportFormat> = {
  '.html': 'html',
  '.htm': 'html',
  '.md': 'markdown',
  '.sarif': 'sarif',
  '.xml': 'junit',
  '.json': 'json',
  '.txt': 'text',
};

function formatFromName(file: string): ReportFormat | undefined {
  return file.endsWith('.sarif.json') ? 'sarif' : EXTENSIONS[path.extname(file).toLowerCase()];
}

export function addOutputOptions(command: Command): Command {
  return command
    .addOption(new Option('-f, --format <format>', 'report format').choices([...REPORT_FORMATS]))
    .option('-o, --output <file>', 'write the report to a file; the format follows from the extension')
    .addOption(
      new Option('--report <[format=]file>', 'write an additional report; can be repeated')
        .argParser(collectReport)
        .default([], 'none'),
    )
    .option('-v, --verbose', 'list compatible changes, risk factors and change ids')
    .option('-q, --quiet', 'print nothing when the check passes');
}

export function addVerdictOptions(command: Command): Command {
  return command
    .option('-p, --policy <name>', 'policy to classify changes with')
    .addOption(
      new Option('--fail-on <level>', 'fail on changes of this kind or worse').choices([
        ...COMPATIBILITIES.filter((c) => c !== 'compatible'),
        'none',
      ]),
    )
    .option('--max-risk <score>', 'fail when the risk score exceeds this value (0 to 100)', parseScore)
    .option('--include-docs', 'also report changes of descriptions')
    .option('--strict', 'fail when a specification contains errors');
}

function collectReport(value: string, previous: NonNullable<OutputOptions['report']>) {
  const [, prefix, rest] = /^([a-z]+)=(.+)$/.exec(value) ?? [];
  const file = rest ?? value;
  const format = prefix ?? formatFromName(file);
  if (!REPORT_FORMATS.includes(format as ReportFormat)) {
    throw new InvalidArgumentError(`Use <format>=<file> with one of: ${REPORT_FORMATS.join(', ')}.`);
  }
  return [...previous, { format: format as ReportFormat, file }];
}

function parseScore(value: string): number {
  const score = Number(value);
  if (value.trim() === '' || !(score >= 0 && score <= 100))
    throw new InvalidArgumentError('Expected 0 to 100.');
  return score;
}

/** Command-line options as settings. They are applied on top of the configuration file. */
export function verdictSettings(options: VerdictOptions): VerdictSettings {
  const settings: VerdictSettings = {};
  if (options.policy !== undefined) settings.policy = options.policy;
  if (options.includeDocs) settings.includeDocumentation = true;
  if (options.strict) settings.strict = true;
  if (options.failOn !== undefined || options.maxRisk !== undefined) {
    // `--fail-on` states the complete expectation, so limits from the configuration are lifted first.
    const cleared = { maxBreaking: undefined, maxRisky: undefined, maxBehavioural: undefined };
    settings.thresholds = {
      ...(options.failOn !== undefined && {
        ...cleared,
        failOnSeverity: undefined,
        ...(options.failOn === 'none' && { maxRiskScore: undefined }),
        ...thresholdsFor(options.failOn),
      }),
      ...(options.maxRisk !== undefined && { maxRiskScore: options.maxRisk }),
    } as NonNullable<VerdictSettings['thresholds']>;
  }
  return settings;
}

/** Prints and writes the requested reports. Returns the exit code. */
export async function emit(
  report: AnyReport,
  options: OutputOptions,
  io: Io,
  locate: Locate,
): Promise<number> {
  const render = (format: ReportFormat, toTerminal: boolean): string =>
    renderReport(report, format, {
      locate,
      text: {
        verbose: options.verbose ?? false,
        width: Math.min(io.width, 120),
        ...(toTerminal && { style: styleFor(io, options.color) }),
      },
    });
  if (options.output !== undefined) {
    const format = options.format ?? formatFromName(options.output);
    if (!format) throw new UsageError(`The format of ${options.output} is unclear. Add --format.`);
    await writeReport(options.output, render(format, false), io);
  } else if (!(options.quiet && report.passed)) {
    io.out(render(options.format ?? 'text', true));
  }
  for (const { format, file } of options.report ?? []) await writeReport(file, render(format, false), io);
  if (options.output !== undefined && !options.quiet) {
    io.err(`${report.passed ? 'Passed' : 'Failed'}. Report written to ${options.output}.\n`);
  }
  return report.passed ? EXIT.ok : EXIT.failed;
}

async function writeReport(file: string, content: string, io: Io): Promise<void> {
  const absolute = path.resolve(io.cwd, file);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, content);
}
