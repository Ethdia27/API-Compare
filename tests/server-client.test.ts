import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { run } from '@apicompare/cli';
import { ApiCompareClient } from '@apicompare/sdk';
import {
  type Connection,
  connect,
  createApp,
  createInlineEvaluator,
  createTeam,
  createToken,
  readConfig,
} from '@apicompare/server';
import { afterAll, beforeAll, expect, it } from 'vitest';

/** The command line, the client and the server together, over real HTTP. */

const examples = path.resolve(import.meta.dirname, '../examples/openapi');
let connection: Connection;
let app: Awaited<ReturnType<typeof createApp>>;
let url: string;
let token: string;
let cwd: string;

beforeAll(async () => {
  connection = await connect('pglite:memory');
  await connection.migrate();
  const config = { ...readConfig({ DATABASE_URL: 'pglite:memory' }), logLevel: 'silent' };
  app = await createApp({ config, db: connection.db, evaluator: createInlineEvaluator() });
  await app.listen({ host: '127.0.0.1', port: 0 });
  url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const team = await createTeam(connection.db, 'Team');
  token = (await createToken(connection.db, { teamId: team.id, name: 'ci', role: 'editor' })).token;
  cwd = await mkdtemp(path.join(tmpdir(), 'apicompare-push-'));
  await writeFile(
    path.join(cwd, 'apicompare.config.yaml'),
    `version: 1\nserver: ${url}\nservices:\n  - { name: Order Service, spec: openapi.yaml }\n`,
  );
});

afterAll(async () => {
  await app.close();
  await connection.close();
  await rm(cwd, { recursive: true, force: true });
});

async function cli(args: string[], env: Record<string, string> = { APICOMPARE_TOKEN: token }) {
  let out = '';
  let err = '';
  const code = await run(args, {
    cwd,
    env,
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
    interactive: false,
    width: 100,
  });
  return { code, out, err };
}

const use = async (file: string) =>
  writeFile(path.join(cwd, 'openapi.yaml'), await readFile(path.join(examples, file)));

it('uploads a release, then gates a candidate with the rules of the server', async () => {
  await use('orders-v1.yaml');
  expect(await cli(['push'], {})).toMatchObject({
    code: 2,
    err: expect.stringContaining('APICOMPARE_TOKEN'),
  });
  expect(await cli(['push'])).toMatchObject({ code: 2, err: expect.stringContaining('was not found') });
  expect(await cli(['push', '--create'])).toMatchObject({
    code: 0,
    out: expect.stringContaining('uploaded 1.4.0'),
  });
  expect((await cli(['push'])).out).toContain('unchanged 1.4.0');

  await use('orders-v2-breaking.yaml');
  const env = {
    APICOMPARE_TOKEN: token,
    GITHUB_REF: 'refs/pull/42/merge',
    GITHUB_SHA: 'abc',
    GITHUB_HEAD_REF: 'feature',
  };
  const candidate = await cli(['push', '--candidate'], env);
  expect(candidate).toMatchObject({ code: 1, out: expect.stringMatching(/failed · 14 breaking.*1\.4\.0/) });

  const client = new ApiCompareClient({ url, token });
  const [project] = await client.projects();
  expect(project).toMatchObject({
    slug: 'order-service',
    baseline: '1.4.0',
    versions: 1,
    latest: { new: '#42', origin: { commit: 'abc', branch: 'feature', pullRequest: 42 } },
  });
  const { report } = await client.comparison('order-service', project!.latest!.id);
  expect(report.changes.length).toBeGreaterThan(10);
});

it('explains connection problems', async () => {
  const client = new ApiCompareClient({ url: 'http://127.0.0.1:1', token });
  await expect(client.me()).rejects.toThrow(/could not be reached/);
  await expect(new ApiCompareClient({ url, token: 'apc_wrong' }).me()).rejects.toMatchObject({ status: 401 });
});
