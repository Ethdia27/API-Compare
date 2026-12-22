import { parseArgs } from 'node:util';
import { count } from 'drizzle-orm';
import { createTeam, createToken } from './access.js';
import { createApp } from './app.js';
import { readConfig } from './config.js';
import { connect, type Database } from './db/index.js';
import { ROLES, type Role, teams } from './db/schema.js';
import { createWorkerEvaluator } from './evaluator.js';

const HELP = `Usage: apicompare-server [command]

Commands:
  serve                                  migrate the database and start the server (default)
  migrate                                migrate the database and exit
  create-team --name <name>              create a team and print its first administrator token
  create-token --team <slug> --name <name> --role <${ROLES.join('|')}>
                                         create a token for a team and print it

Configuration is read from environment variables. See docs/self-hosting.md.
`;

export async function main(args: string[], env: Record<string, string | undefined>): Promise<void> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      name: { type: 'string' },
      team: { type: 'string' },
      role: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const command = positionals[0] ?? 'serve';
  if (values.help) {
    process.stdout.write(HELP);
    return;
  }
  const config = readConfig(env);
  const connection = await connect(config.databaseUrl);
  await connection.migrate();
  const { db } = connection;

  const option = (name: 'name' | 'team' | 'role'): string => {
    const value = values[name];
    if (!value) throw new Error(`--${name} is required.\n\n${HELP}`);
    return value;
  };
  switch (command) {
    case 'serve':
      break;
    case 'migrate':
      await connection.close();
      return;
    case 'create-team': {
      const team = await createTeam(db, option('name'));
      const { token } = await createToken(db, { teamId: team.id, name: 'Administrator', role: 'admin' });
      process.stdout.write(`Team "${team.slug}" created. Administrator token, shown only once:\n${token}\n`);
      await connection.close();
      return;
    }
    case 'create-token': {
      const role = option('role') as Role;
      if (!ROLES.includes(role)) throw new Error(`--role must be one of ${ROLES.join(', ')}.`);
      const team = (await db.select().from(teams)).find((t) => t.slug === option('team'));
      if (!team) throw new Error(`There is no team "${values.team}".`);
      const { token } = await createToken(db, { teamId: team.id, name: option('name'), role });
      process.stdout.write(`${token}\n`);
      await connection.close();
      return;
    }
    default:
      throw new Error(`Unknown command "${command}".\n\n${HELP}`);
  }

  await bootstrap(db, config.bootstrapToken, config.bootstrapTeam);
  const evaluator = createWorkerEvaluator(config.workers, config.comparisonTimeout);
  const app = await createApp({ config, db, evaluator });
  let stopping = false;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      app.log.info(`${signal} received, shutting down`);
      void app
        .close()
        .then(() => connection.close())
        .then(() => process.exit(0));
    });
  }
  await app.listen({ host: config.host, port: config.port });
}

async function bootstrap(db: Database, token: string | undefined, name: string): Promise<void> {
  if (token === undefined) return;
  const [existing] = await db.select({ value: count() }).from(teams);
  if (existing!.value > 0) return;
  const team = await createTeam(db, name);
  await createToken(db, { teamId: team.id, name: 'Administrator', role: 'admin' }, token);
}
