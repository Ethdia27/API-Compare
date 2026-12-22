import { ApiError, ConfigError, SpecParseError, StoreError, VERSION } from '@apicompare/sdk';
import { Command, CommanderError } from 'commander';
import * as commands from './commands.js';
import { EXIT, type Io, processIo, UsageError } from './io.js';
import { addOutputOptions, addVerdictOptions } from './output.js';

export { EXIT, type Io } from './io.js';

/** Runs the command line and returns the exit code. Never calls `process.exit`, so output is always flushed. */
export async function run(args: readonly string[], io: Io = processIo()): Promise<number> {
  let exitCode: number = EXIT.ok;
  const program = createProgram(io, (code) => {
    exitCode = code;
  });
  try {
    await program.parseAsync([...args], { from: 'user' });
    return exitCode;
  } catch (error) {
    if (error instanceof CommanderError) return error.exitCode === 0 ? EXIT.ok : EXIT.error;
    const expected =
      error instanceof UsageError ||
      error instanceof ConfigError ||
      error instanceof StoreError ||
      error instanceof ApiError ||
      error instanceof SpecParseError ||
      (error instanceof Error && error.name === 'ComparisonError');
    if (expected) {
      io.err(`error: ${error.message}\n`);
      if (error instanceof SpecParseError) {
        for (const d of error.diagnostics.slice(1, 10)) {
          io.err(`  ${d.message}${d.line === undefined ? '' : ` (line ${d.line})`}\n`);
        }
      }
      if (error instanceof ApiError) for (const detail of error.details) io.err(`  ${detail}\n`);
    } else {
      // Not foreseen, so the stack trace is worth more than a tidy message.
      io.err(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    }
    return EXIT.error;
  }
}

function createProgram(io: Io, setExitCode: (code: number) => void): Command {
  const program = new Command('apicompare')
    .description('Finds breaking changes between versions of an API.')
    .version(VERSION)
    .option('-c, --config <file>', 'configuration file; found automatically by default')
    .option('--color', 'always use colours')
    .option('--no-color', 'never use colours')
    .exitOverride()
    .configureOutput({ writeOut: io.out, writeErr: io.err })
    .showSuggestionAfterError()
    .addHelpText(
      'after',
      '\nExit codes: 0 passed, 1 a threshold was exceeded, 2 the command could not be carried out.',
    );

  /** Commander passes positional arguments, the command's options and the command itself. */
  const action =
    <A extends unknown[]>(work: (...args: A) => Promise<number>) =>
    async (...args: unknown[]): Promise<void> => {
      const command = args.pop() as Command;
      args.pop();
      const options = command.optsWithGlobals();
      // `--color` has no default, but declaring `--no-color` gives it one. Only an explicit choice counts.
      if (program.getOptionValueSource('color') === 'default') delete options.color;
      setExitCode(await work(...([...args, options, io] as unknown as A)));
    };

  const specOptions = (command: Command): Command =>
    command
      .option('--spec-format <id>', 'format of the specification, when detection fails')
      .option('--import-root <dir...>', 'directory that protobuf imports are resolved against')
      .option('--allow-remote-refs', 'load http(s) references inside specifications');

  addOutputOptions(
    addVerdictOptions(
      specOptions(
        program
          .command('diff')
          .summary('compare two specifications')
          .description(
            'Compares two specifications. Each can be a file, a URL or git:<ref>:<path>, for example\n' +
              '  apicompare diff git:v1.4.0:openapi.yaml openapi.yaml',
          )
          .argument('<old>', 'the version clients use today')
          .argument('<new>', 'the version that will replace it'),
      ),
    ),
  )
    .option('-s, --service <name>', 'apply the settings of this configured service')
    .action(action(commands.diff));

  addOutputOptions(
    addVerdictOptions(
      program
        .command('check')
        .summary('compare configured services with their baselines')
        .argument('[services...]', 'names or globs; all services by default'),
    ),
  )
    .option(
      '--against <baseline>',
      'compare with this instead: stored[:<label>], git:<ref>[:<path>] or a file',
    )
    .action(action(commands.check));

  const baseline = program.command('baseline').summary('manage stored versions');
  baseline
    .command('save')
    .description('Stores the current specifications as the new baseline.')
    .argument('[services...]', 'names or globs; all services by default')
    .option('-l, --label <label>', 'label of the version; the API version by default')
    .option('--force', 'replace a version with the same label')
    .option('--no-use', 'store the version without making it the baseline')
    .action(action(commands.baselineSave));
  baseline.command('list').argument('[services...]').action(action(commands.baselineList));
  baseline.command('use').argument('<service>').argument('<label>').action(action(commands.baselineUse));
  baseline
    .command('remove')
    .argument('<service>')
    .argument('<label>')
    .action(action(commands.baselineRemove));

  program
    .command('history')
    .summary('compare each stored version with the one before')
    .argument('<service>')
    .option('--json', 'print complete reports as JSON')
    .action(action(commands.history));

  program
    .command('accept')
    .summary('add an ignore rule for a reviewed change')
    .argument('<change-id>', 'shown by --verbose and in JSON and HTML reports')
    .requiredOption('-r, --reason <text>', 'why the change is acceptable')
    .option('-e, --expires <date>', 'last day the exception is valid')
    .option('--approved-by <name>', 'who approved it')
    .option('--link <url>', 'ticket or discussion')
    .action(action(commands.accept));

  program
    .command('push')
    .summary('send specifications to an APICompare server')
    .description(
      'Uploads the current specifications as released versions, or compares them as candidates.\n' +
        'The access token is read from the environment variable APICOMPARE_TOKEN.',
    )
    .argument('[services...]', 'names or globs; all services by default')
    .option('--server <url>', 'address of the server')
    .option('--candidate', "compare with the server's baseline without storing a version")
    .option('--create', 'create projects that do not exist yet')
    .option('-l, --label <label>', 'label of the version; the API version by default')
    .option('--no-use', 'store the version without making it the baseline')
    .action(action(commands.push));

  specOptions(
    program.command('validate').summary('check that specifications can be read').argument('<specs...>'),
  ).action(action(commands.validate));
  specOptions(program.command('inspect').summary('show what APICompare understands').argument('<spec>'))
    .option('--json', 'print the intermediate representation')
    .action(action(commands.inspect));
  specOptions(
    program
      .command('impact')
      .summary('show what depends on a shared type')
      .argument('<spec>')
      .argument('<type>'),
  )
    .option('--json', 'print JSON')
    .action(action(commands.impact));

  program
    .command('rules')
    .summary('list the rules or explain one')
    .argument('[id]')
    .option('--json', 'print JSON')
    .action(action(commands.rules));
  program.command('policies').summary('list the available policies').action(action(commands.policies));
  program
    .command('init')
    .summary('create a configuration file')
    .option('--force', 'replace an existing file')
    .action(action(commands.init));
  program
    .command('config-schema')
    .summary('print the JSON Schema of the configuration file')
    .action(async () => setExitCode(await commands.configSchemaCommand(io)));

  return program;
}
