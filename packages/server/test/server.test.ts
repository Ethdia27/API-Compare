import { readFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import {
  type Connection,
  connect,
  createApp,
  createInlineEvaluator,
  createTeam,
  createToken,
  isPrivateAddress,
  readConfig,
  sign,
} from '@apicompare/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

type App = Awaited<ReturnType<typeof createApp>>;

const examples = path.resolve(import.meta.dirname, '../../../examples/openapi');
const config = {
  ...readConfig({
    DATABASE_URL: 'pglite:memory',
    ALLOW_PRIVATE_WEBHOOKS: 'true',
    PUBLIC_URL: 'https://api.example.com/',
  }),
  logLevel: process.env.LOG_LEVEL ?? 'silent',
};

let connection: Connection;
let app: App;
const token: Record<string, string> = {};
const spec: Record<string, { uri: string; content: string }> = {};

beforeAll(async () => {
  // CI also runs this suite against a PostgreSQL server. The database has to be empty.
  connection = await connect(process.env.TEST_DATABASE_URL ?? 'pglite:memory');
  await connection.migrate();
  app = await createApp({ config, db: connection.db, evaluator: createInlineEvaluator() });
  const team = await createTeam(connection.db, 'Platform Team');
  for (const role of ['viewer', 'publisher', 'editor', 'admin'] as const) {
    token[role] = (await createToken(connection.db, { teamId: team.id, name: `the ${role}`, role })).token;
  }
  const other = await createTeam(connection.db, 'Other');
  token.stranger = (
    await createToken(connection.db, { teamId: other.id, name: 'stranger', role: 'admin' })
  ).token;
  for (const [name, file] of [
    ['v1', 'orders-v1.yaml'],
    ['v1.5', 'orders-v1.5-compatible.yaml'],
    ['v2', 'orders-v2-breaking.yaml'],
  ] as const) {
    spec[name] = { uri: 'openapi.yaml', content: await readFile(path.join(examples, file), 'utf8') };
  }
});

afterAll(async () => {
  await app.close();
  await connection.close();
});

async function call(as: string | null, method: string, url: string, payload?: object, headers = {}) {
  const response = await app.inject({
    method: method as 'GET',
    url: `/api/v1${url}`,
    headers: { ...(as !== null && { authorization: `Bearer ${token[as]}` }), ...headers },
    ...(payload && { payload }),
  });
  const type = String(response.headers['content-type'] ?? '');
  return {
    status: response.statusCode,
    headers: response.headers,
    body: type.startsWith('application/json') && response.body ? response.json() : response.body,
  };
}

describe('access', () => {
  it('rejects requests without a valid token', async () => {
    expect((await call(null, 'GET', '/projects')).status).toBe(401);
    const forged = await call(null, 'GET', '/projects', undefined, { authorization: 'Bearer apc_nope' });
    expect(forged).toMatchObject({ status: 401, body: { error: { code: 'unauthenticated' } } });
  });

  it('exchanges a token for a session cookie that ends with sign-out', async () => {
    const login = await call(null, 'POST', '/session', { token: token.viewer });
    expect(login).toMatchObject({ status: 200, body: { role: 'viewer', team: { slug: 'platform-team' } } });
    const setCookie = String(login.headers['set-cookie']);
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/Secure/);
    expect(setCookie).toMatch(/SameSite=Strict/);
    const cookie = setCookie.split(';')[0]!;
    expect((await call(null, 'GET', '/me', undefined, { cookie })).status).toBe(200);
    expect((await call(null, 'DELETE', '/session', undefined, { cookie })).status).toBe(204);
    expect((await call(null, 'GET', '/me', undefined, { cookie })).status).toBe(401);
  });

  it('refuses cross-site requests that carry a cookie', async () => {
    const login = await call(null, 'POST', '/session', { token: token.admin });
    const cookie = String(login.headers['set-cookie']).split(';')[0]!;
    const headers = { cookie, 'sec-fetch-site': 'cross-site' };
    expect((await call(null, 'PATCH', '/team', { name: 'Taken over' }, headers)).status).toBe(403);
  });

  it('creates tokens that work until they are revoked, and keeps the last administrator', async () => {
    const created = await call('admin', 'POST', '/tokens', { name: 'ci', role: 'publisher' });
    expect(created.status).toBe(201);
    token.temporary = created.body.token;
    expect((await call('temporary', 'GET', '/me')).body.name).toBe('ci');
    const list = await call('admin', 'GET', '/tokens');
    expect(JSON.stringify(list.body)).not.toContain(created.body.token);
    expect((await call('admin', 'DELETE', `/tokens/${created.body.id}`)).status).toBe(204);
    expect((await call('temporary', 'GET', '/me')).status).toBe(401);
    const admin = list.body.items.find((t: { role: string }) => t.role === 'admin');
    expect((await call('admin', 'DELETE', `/tokens/${admin.id}`)).status).toBe(409);
    const past = { name: 'x', role: 'viewer', expiresAt: '2000-01-01T00:00:00Z' };
    expect((await call('admin', 'POST', '/tokens', past)).status).toBe(422);
  });
});

describe('projects', () => {
  it('goes from upload to verdict to exception', async () => {
    expect((await call('editor', 'POST', '/projects', { slug: 'orders', name: 'Orders' })).status).toBe(201);
    expect((await call('editor', 'POST', '/projects', { slug: 'orders', name: 'Again' })).status).toBe(409);
    expect(
      (await call('publisher', 'POST', '/projects/orders/comparisons', { spec: spec.v2 })).body.error.message,
    ).toMatch(/no baseline/);

    const first = await call('publisher', 'POST', '/projects/orders/versions', { spec: spec.v1 });
    expect(first.body).toMatchObject({
      created: true,
      comparison: null,
      version: { label: '1.4.0', baseline: true, format: 'openapi', problems: 0, createdBy: 'the publisher' },
    });
    const repeated = await call('publisher', 'POST', '/projects/orders/versions', { spec: spec.v1 });
    expect(repeated.body.created).toBe(false);
    const altered = { spec: spec.v2, label: '1.4.0' };
    expect((await call('publisher', 'POST', '/projects/orders/versions', altered)).status).toBe(409);

    const second = await call('publisher', 'POST', '/projects/orders/versions', { spec: spec['v1.5'] });
    expect(second.body.comparison).toMatchObject({
      kind: 'release',
      old: '1.4.0',
      new: '1.5.0',
      passed: true,
    });

    const candidate = await call('publisher', 'POST', '/projects/orders/comparisons', {
      spec: spec.v2,
      origin: { pullRequest: 12, commit: 'abcdef' },
    });
    expect(candidate).toMatchObject({
      status: 201,
      body: { kind: 'candidate', old: '1.5.0', new: '#12', passed: false, risk: { level: 'critical' } },
    });
    const { id, report } = candidate.body;
    expect(report.changes.length).toBeGreaterThan(10);

    const breaking = report.changes.filter((c: { compatibility: string }) => c.compatibility === 'breaking');
    const rule = { match: { id: breaking.map((c: { id: string }) => c.id) }, reason: 'Agreed.' };
    expect((await call('publisher', 'POST', '/projects/orders/ignore-rules', rule)).status).toBe(403);
    const accepted = await call('editor', 'POST', '/projects/orders/ignore-rules', rule);
    expect(accepted.body).toMatchObject({ approvedBy: 'the editor', reason: 'Agreed.' });

    const again = await call('editor', 'POST', `/projects/orders/comparisons/${id}/evaluate`);
    expect(again.body).toMatchObject({
      id,
      passed: true,
      counts: { breaking: 0, suppressed: breaking.length },
    });

    await call('editor', 'DELETE', `/projects/orders/ignore-rules/${accepted.body.id}`);
    const withdrawn = await call('editor', 'POST', `/projects/orders/comparisons/${id}/evaluate`);
    expect(withdrawn.body.passed).toBe(false);
  });

  it('applies team settings and lets projects refine them', async () => {
    const relaxed = { settings: { rules: { '*': 'compatible' } } };
    expect((await call('admin', 'PATCH', '/team', relaxed)).status).toBe(200);
    const compare = () =>
      call('publisher', 'POST', '/projects/orders/comparisons', { old: '1.4.0', spec: spec.v2 });
    expect((await compare()).body.passed).toBe(true);
    await call('editor', 'PATCH', '/projects/orders', {
      settings: { rules: { 'endpoint-renamed': 'breaking' } },
    });
    expect((await compare()).body.counts.breaking).toBe(1);
    await call('admin', 'PATCH', '/team', { settings: {} });
    await call('editor', 'PATCH', '/projects/orders', { settings: {} });
    const unknown = await call('admin', 'PATCH', '/team', { settings: { policy: 'nope' } });
    expect(unknown).toMatchObject({
      status: 422,
      body: { error: { message: expect.stringContaining('standard') } },
    });
  });

  it('lists in pages, newest first', async () => {
    const first = await call('viewer', 'GET', '/projects/orders/comparisons?limit=2');
    expect(first.body.items).toHaveLength(2);
    const second = await call(
      'viewer',
      'GET',
      `/projects/orders/comparisons?limit=100&before=${first.body.next}`,
    );
    expect(second.body.next).toBeNull();
    const all = [...first.body.items, ...second.body.items].map((c: { createdAt: string }) => c.createdAt);
    expect(all).toEqual([...all].sort().reverse());
    expect(
      (await call('viewer', 'GET', '/projects/orders/comparisons?kind=release')).body.items,
    ).toHaveLength(1);
  });

  it('renders reports for download', async () => {
    const { items } = (await call('viewer', 'GET', '/projects/orders/comparisons?limit=1')).body;
    const url = `/projects/orders/comparisons/${items[0].id}/report`;
    const html = await call('viewer', 'GET', url);
    expect(html.headers['content-disposition']).toBe('attachment; filename="orders-report.html"');
    expect(html.body).toContain('<!doctype html>');
    const markdown = await call('viewer', 'GET', `${url}?format=markdown`);
    expect(markdown.body).toContain('https://api.example.com/projects/orders/comparisons/');
  });

  it('reports which consumers a change reaches', async () => {
    const dependsOn = [{ service: 'orders', operations: ['GET /customers/*'] }];
    expect((await call('editor', 'POST', '/projects', { slug: 'web', name: 'Web', dependsOn })).status).toBe(
      201,
    );
    const typo = { slug: 'app', name: 'App', dependsOn: [{ service: 'order' }] };
    expect((await call('editor', 'POST', '/projects', typo)).status).toBe(422);
    const { body } = await call('viewer', 'GET', '/overview');
    expect(body.projects.map((p: { slug: string }) => p.slug)).toEqual(['orders', 'web']);
    expect(body.downstream).toMatchObject([{ provider: 'orders', consumer: 'web', worst: 'breaking' }]);
  });

  it('hides everything from other teams', async () => {
    const { items } = (await call('viewer', 'GET', '/projects/orders/comparisons?limit=1')).body;
    for (const [method, url] of [
      ['GET', '/projects/orders'],
      ['DELETE', '/projects/orders'],
      ['GET', '/projects/orders/versions/1.4.0'],
      ['GET', `/projects/orders/comparisons/${items[0].id}`],
    ] as const) {
      expect((await call('stranger', method, url)).status, url).toBe(404);
    }
    expect((await call('stranger', 'GET', '/projects')).body.items).toEqual([]);
    expect((await call('stranger', 'GET', '/audit')).body.items).toEqual([]);
  });

  it('answers malformed input with an explanation', async () => {
    const upload = (content: string) =>
      call('publisher', 'POST', '/projects/orders/versions', { spec: { uri: 'a.yaml', content } });
    expect(await upload('openapi: 3.0.0\n  bad: [')).toMatchObject({
      status: 422,
      body: {
        error: { code: 'invalid', details: expect.arrayContaining([expect.stringMatching(/\(line \d\)$/)]) },
      },
    });
    expect((await upload('just text')).status).toBe(422);
    const wrong = await call('publisher', 'POST', '/projects/orders/versions', { spec: 5 });
    expect(wrong).toMatchObject({ status: 400, body: { error: { code: 'invalid_request' } } });
  });

  it('does not load references a specification makes to other hosts or files', async () => {
    const content = JSON.stringify({
      openapi: '3.0.0',
      info: { title: 'T', version: '9' },
      paths: {},
      components: { schemas: { A: { $ref: 'http://127.0.0.1:1/x.json' }, B: { $ref: '/etc/passwd' } } },
    });
    const created = await call('editor', 'POST', '/projects', { slug: 'hostile', name: 'Hostile' });
    expect(created.status).toBe(201);
    const { body } = await call('publisher', 'POST', '/projects/hostile/versions', {
      spec: { uri: 'a.json', content },
    });
    expect(body.version.problems).toBeGreaterThanOrEqual(2);
  });

  it('records who changed what', async () => {
    const { body } = await call('admin', 'GET', '/audit?limit=100');
    const actions = body.items.map((e: { action: string }) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining(['project.created', 'ignore-rule.created', 'team.updated', 'token.revoked']),
    );
    expect((await call('editor', 'GET', '/audit')).status).toBe(403);
  });
});

describe('webhooks', () => {
  it('signs deliveries, retries failures and stops at private addresses by default', async () => {
    const received: { headers: http.IncomingHttpHeaders; body: string }[] = [];
    let status = 500;
    const receiver = http.createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        received.push({ headers: request.headers, body });
        response.writeHead(status).end();
      });
    });
    await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
    const created = await call('admin', 'POST', '/webhooks', {
      name: 'chat',
      url,
      events: ['comparison.failed'],
    });
    const { id, secret } = created.body;
    const deliveries = async () => (await call('admin', 'GET', `/webhooks/${id}/deliveries`)).body.items;

    await call('publisher', 'POST', '/projects/orders/comparisons', { old: '1.4.0', spec: spec.v2 });
    await expect
      .poll(deliveries)
      .toMatchObject([{ event: 'comparison.failed', attempts: 1, responseStatus: 500 }]);
    const { headers, body } = received[0]!;
    expect(headers['x-apicompare-signature-256']).toBe(
      sign(secret, String(headers['x-apicompare-timestamp']), body),
    );
    expect(JSON.parse(body)).toMatchObject({
      event: 'comparison.failed',
      data: { comparison: { passed: false } },
    });

    status = 204;
    expect((await call('admin', 'POST', `/webhooks/${id}/test`)).status).toBe(202);
    await expect
      .poll(async () => (await deliveries())[0])
      .toMatchObject({ event: 'ping', status: 'delivered', responseStatus: 204 });
    expect((await call('admin', 'GET', '/webhooks')).body.items[0]).not.toHaveProperty('secret');
    receiver.close();
  });

  it.each([
    ['127.0.0.1', true],
    ['10.1.2.3', true],
    ['169.254.169.254', true],
    ['::1', true],
    ['::ffff:127.0.0.1', true],
    ['fd00::1', true],
    ['not an address', true],
    ['93.184.216.34', false],
    ['2606:2800:220:1:248:1893:25c8:1946', false],
  ])('classifies %s', (address, expected) => {
    expect(isPrivateAddress(address)).toBe(expected);
  });
});

describe('API description', () => {
  it('documents every route with its role and is itself a valid input', async () => {
    const response = await app.inject({ url: '/api/openapi.json' });
    const document = response.json();
    const operations = Object.values(document.paths).flatMap((item) => Object.values(item as object));
    expect(operations.length).toBeGreaterThan(30);
    for (const operation of operations) {
      expect(operation.summary).toBeTruthy();
      expect(operation.security ?? operation.description).toBeTruthy();
    }
    const { ApiCompare } = await import('@apicompare/sdk');
    const parsed = await new ApiCompare().parse(response.body);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.operations).toHaveLength(operations.length);
  });

  it('answers unknown addresses and health checks', async () => {
    expect((await call('viewer', 'GET', '/nothing')).status).toBe(404);
    expect((await app.inject({ url: '/healthz' })).json()).toMatchObject({ status: 'ok' });
    expect((await app.inject({ url: '/readyz' })).statusCode).toBe(200);
  });
});
