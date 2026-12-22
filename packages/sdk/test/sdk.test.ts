import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  ApiCompare,
  appendIgnoreRule,
  type ConfigInput,
  compareSpecs,
  configJsonSchema,
  createDocument,
  createOperation,
  createSourceLocator,
  definePlugin,
  loadFile,
  loadFromGit,
  mergeSettings,
  Project,
  parseConfig,
  reportJsonSchema,
  reportSchema,
  VersionStore,
} from '@apicompare/sdk';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'apicompare-sdk-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function write(files: Record<string, unknown>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  }
}

const spec = (properties: Record<string, unknown>, version = '1.0.0') => ({
  openapi: '3.0.3',
  info: { title: 'Users', version },
  paths: {
    '/users': {
      get: {
        responses: {
          200: {
            description: 'ok',
            content: { 'application/json': { schema: { type: 'object', properties } } },
          },
        },
      },
    },
  },
});

const V1 = spec({ id: { type: 'string' }, name: { type: 'string' } });
const V2 = spec({ id: { type: 'string' } }, '2.0.0');

describe('ApiCompare', () => {
  it('compares two texts with the built-in plugins', async () => {
    const report = await compareSpecs(JSON.stringify(V1), JSON.stringify(V2));
    expect(report.passed).toBe(false);
    expect(report.changes.filter((c) => c.compatibility === 'breaking')).toMatchObject([
      { ruleId: 'response-optional-field-removed' },
    ]);
  });

  it('applies overrides, custom rules and thresholds', async () => {
    const report = await compareSpecs(JSON.stringify(V1), JSON.stringify(V2), {
      rules: { 'response-optional-field-removed': 'risky' },
      customRules: [
        {
          id: 'names',
          match: { path: 'name' },
          set: { severity: 'critical' },
          reason: 'Names are essential.',
        },
      ],
      thresholds: { failOnSeverity: 'critical' },
    });
    expect(report.changes[0]).toMatchObject({ compatibility: 'risky', severity: 'critical' });
    expect(report.violations).toMatchObject([{ threshold: 'failOnSeverity' }]);
  });

  it('refuses specifications with errors in strict mode only', async () => {
    const broken = JSON.stringify({ ...V1, paths: { '/x': { $ref: '#/nowhere' } } });
    await expect(compareSpecs(broken, broken)).resolves.toMatchObject({ passed: true });
    await expect(compareSpecs(broken, broken, { strict: true })).rejects.toThrow(/cannot be resolved/);
  });

  it('bundles every referenced file, and the bundle is self-contained', async () => {
    await write({
      'api/openapi.json': spec({ user: { $ref: '../shared/user.json#/User' } }),
      'shared/user.json': { User: { type: 'object', properties: { address: { $ref: 'address.json' } } } },
      'shared/address.json': { type: 'object', properties: { city: { type: 'string' } } },
    });
    const api = new ApiCompare();
    const { source, context } = await loadFile('api/openapi.json', { root });
    const { bundle, document } = await api.bundle(source, context);
    expect(Object.keys(bundle.files)).toEqual(['shared/address.json', 'shared/user.json']);
    const again = await api.parse(JSON.parse(JSON.stringify(bundle)));
    expect(again).toEqual(document);
  });

  it('accepts plugins with new formats, rules and policies', async () => {
    const routes = definePlugin({
      name: 'routes',
      adapters: [
        {
          id: 'routes',
          name: 'Route list',
          extensions: ['.routes'],
          detect: ({ content }) => (/^(GET|POST) \//.test(content) ? 0.9 : 0),
          parse: async ({ content }) => {
            const document = createDocument({
              format: 'routes',
              formatVersion: '1',
              info: { title: 'Routes', version: '' },
            });
            for (const line of content.trim().split('\n')) {
              document.operations.push(createOperation({ id: line, kind: 'http', label: line }));
            }
            return document;
          },
        },
      ],
      rules: [
        {
          id: 'route-gone',
          codes: ['operation.removed'],
          formats: ['routes'],
          compatibility: 'breaking',
          severity: 'low',
          summary: 'A route disappeared.',
          explanation: 'The route is gone.',
        },
      ],
    });
    const report = await new ApiCompare({ plugins: [routes] }).compare('GET /a\nPOST /b', 'GET /a');
    expect(report.changes).toMatchObject([
      { ruleId: 'route-gone', severity: 'low', location: { label: 'POST /b' } },
    ]);
  });
});

describe('report schema', () => {
  it('accepts reports, also after they have been stored as JSON', async () => {
    const report = await compareSpecs(JSON.stringify(V1), JSON.stringify(V2));
    const stored = JSON.parse(JSON.stringify(report));
    expect(reportSchema.parse(stored)).toEqual(report);
    expect(reportJsonSchema()).toHaveProperty('anyOf');
  });
});

describe('configuration', () => {
  it('lists every problem with its position', () => {
    const invalid = {
      version: 1,
      thresholds: { maxBreaking: -1 },
      ignore: [{ match: {}, reason: 'x' }, { match: { rule: 'a' } }],
      services: [
        { name: 'a', spec: 'a.yaml', dependsOn: ['b'] },
        { name: 'a', spec: 'b.yaml', colour: 'red' },
      ],
    };
    let message = '';
    try {
      parseConfig(invalid);
    } catch (error) {
      message = (error as Error).message;
    }
    for (const position of ['thresholds.maxBreaking', 'ignore[0].match', 'ignore[1].reason', 'services[1]']) {
      expect(message).toContain(`${position}:`);
    }
    expect(() => parseConfig({ version: 1, services: [{ name: 'a', spec: 'a', dependsOn: ['b'] }] })).toThrow(
      /Unknown service "b"/,
    );
  });

  it('requires a real date for expiring rules', () => {
    const config = (expires: unknown) => ({
      version: 1,
      ignore: [{ match: { rule: 'a' }, reason: 'x', expires }],
    });
    expect(() => parseConfig(config('soon'))).toThrow(/date/);
    expect(parseConfig(config('2030-01-02')).ignore?.[0]?.expires).toBe('2030-01-02');
  });

  it('merges service settings into workspace settings', () => {
    const merged = mergeSettings(
      { policy: 'strict', rules: { a: 'off', b: 'risky' }, thresholds: { maxBreaking: 0, maxRisky: 3 } },
      { rules: { b: 'off' }, thresholds: { maxRisky: 0 }, risk: { decay: 0.2, points: { x: 1 } } },
    );
    expect(merged).toMatchObject({
      policy: 'strict',
      rules: { a: 'off', b: 'off' },
      thresholds: { maxBreaking: 0, maxRisky: 0 },
      risk: { decay: 0.2, points: { x: 1 } },
    });
  });

  it('describes itself as JSON Schema', () => {
    expect(configJsonSchema()).toMatchObject({ type: 'object', required: ['version'] });
  });

  it('adds ignore rules without losing comments', async () => {
    await write({ 'c.yaml': '# keep me\nversion: 1\nignore: []\n' });
    const file = path.join(root, 'c.yaml');
    await appendIgnoreRule(file, { match: { id: 'abc' }, reason: 'one' });
    await appendIgnoreRule(file, { match: { id: 'def' }, reason: 'two' });
    const text = await readFile(file, 'utf8');
    expect(text).toContain('# keep me');
    expect(text).toMatch(/id: abc[\s\S]*id: def/);
  });
});

describe('files', () => {
  it('does not follow references out of the project, nor through symbolic links', async () => {
    await write({
      'secret.json': { User: { type: 'string' } },
      'project/a.json': spec({ user: { $ref: '../secret.json#/User' } }),
      'project/b.json': spec({ user: { $ref: './link.json#/User' } }),
      'project/c.json': spec({ user: { $ref: 'file:///etc/passwd' } }),
      'project/d.json': spec({ user: { $ref: 'https://example.com/user.json' } }),
    });
    await symlink(path.join(root, 'secret.json'), path.join(root, 'project/link.json'));
    const api = new ApiCompare();
    for (const [file, reason] of [
      ['a.json', /leaves the project/],
      ['b.json', /leaves the project/],
      ['c.json', /Unsupported kind/],
      ['d.json', /Remote references are not allowed/],
    ] as const) {
      const { source, context } = await loadFile(file, { root: path.join(root, 'project') });
      const document = await api.parse(source, context);
      expect(document.diagnostics.map((d) => d.message).join(), file).toMatch(reason);
    }
  });

  it('reads protobuf imports from additional roots', async () => {
    await write({
      'proto/api.proto': 'syntax = "proto3"; import "common.proto"; message A { B b = 1; }',
      'vendor/common.proto': 'syntax = "proto3"; message B { string x = 1; }',
    });
    const { source, context } = await loadFile('proto/api.proto', { root, importRoots: ['vendor'] });
    const document = await new ApiCompare().parse(source, context);
    expect(document.diagnostics).toEqual([]);
    expect(document.types.map((t) => t.name)).toContain('B');
  });
});

describe('git', () => {
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

  beforeEach(async () => {
    git('init', '-q', '-b', 'main');
    await write({
      'svc/openapi.json': spec({ user: { $ref: 'user.json' } }),
      'svc/user.json': { type: 'object', properties: { id: { type: 'string' }, age: { type: 'integer' } } },
    });
    git('add', '.');
    git('commit', '-qm', 'one');
    git('tag', 'v1');
  });

  it('reads a specification and its references at a revision', async () => {
    await write({ 'svc/user.json': { type: 'object', properties: { id: { type: 'string' } } } });
    const api = new ApiCompare();
    const before = await loadFromGit('v1', 'openapi.json', { root: path.join(root, 'svc') });
    const after = await loadFile('openapi.json', { root: path.join(root, 'svc') });
    const report = api.compareDocuments(
      await api.parse(before.source, before.context),
      await api.parse(after.source, after.context),
    );
    expect(report.changes).toMatchObject([{ ruleId: 'response-optional-field-removed' }]);
  });

  it('tells a missing revision from a missing file and rejects options in disguise', async () => {
    await expect(loadFromGit('nope', 'svc/openapi.json', { root })).rejects.toThrow(
      /revision "nope" does not exist/,
    );
    await expect(loadFromGit('v1', 'svc/other.json', { root })).rejects.toThrow(/does not exist at v1/);
    await expect(loadFromGit('--output=x', 'svc/openapi.json', { root })).rejects.toThrow(/not a valid/);
  });

  it('treats a service that is new on the branch as new, not as an error', async () => {
    await write({
      'apicompare.config.json': {
        version: 1,
        services: [
          { name: 'old', spec: 'svc/openapi.json', baseline: 'git:v1' },
          { name: 'fresh', spec: 'fresh.json', baseline: 'git:v1' },
          { name: 'broken', spec: 'missing.json', baseline: 'git:v1' },
        ],
      } satisfies ConfigInput,
      'fresh.json': V1,
    });
    const { report } = await (await Project.load({ cwd: root })).check();
    expect(report.services.map((s) => [s.name, s.status])).toEqual([
      ['old', 'compared'],
      ['fresh', 'new'],
      ['broken', 'failed'],
    ]);
    expect(report.passed).toBe(false);
  });
});

describe('VersionStore', () => {
  const bundle = (content: unknown) => ({ uri: 'openapi.json', content: JSON.stringify(content), files: {} });

  it('keeps versions, a baseline and refuses to overwrite silently', async () => {
    const store = new VersionStore(path.join(root, 'store'));
    expect(await store.load('users')).toBeUndefined();
    await store.save('users', bundle(V1), { apiVersion: '1.0.0' });
    expect(await store.save('users', bundle(V1), { apiVersion: '1.0.0' })).toMatchObject({ created: false });
    await expect(store.save('users', bundle(V2), { apiVersion: '1.0.0' })).rejects.toThrow(/already exists/);
    await store.save('users', bundle(V2), { apiVersion: '2.0.0', baseline: false });
    expect((await store.load('users'))?.version.label).toBe('1.0.0');
    await store.setBaseline('users', '2.0.0');
    await expect(store.remove('users', '2.0.0')).rejects.toThrow(/baseline/);
    await store.remove('users', '1.0.0');
    expect((await store.list('users')).versions.map((v) => v.label)).toEqual(['2.0.0']);
    expect(await store.services()).toEqual(['users']);
  });

  it('keeps names apart that would share a file name, and stays inside its directory', async () => {
    const store = new VersionStore(path.join(root, 'store'));
    for (const service of ['a/b', 'a-b', '../../evil', 'A-B', '..']) {
      await store.save(service, bundle({ service }), { apiVersion: '../../x' });
    }
    for (const service of ['a/b', 'a-b', '../../evil', 'A-B', '..']) {
      expect((await store.load(service))?.bundle.content).toBe(JSON.stringify({ service }));
    }
    expect(await store.services()).toHaveLength(5);
    await expect(readFile(path.join(root, 'evil/index.json'))).rejects.toThrow();
  });
});

describe('Project', () => {
  it('finds services through wildcards and reports downstream impact', async () => {
    await write({
      'apicompare.config.yaml': [
        'version: 1',
        'services:',
        '  - name: "*"',
        '    spec: services/*/openapi.json',
        '  - name: web',
        '    spec: web/openapi.json',
        '    dependsOn: [users]',
        '',
      ].join('\n'),
      'services/users/openapi.json': V1,
      'services/orders/openapi.json': V1,
      'services/README.md': 'not a service',
      'web/openapi.json': V1,
    });
    const project = await Project.load({ cwd: path.join(root, 'services/users') });
    expect(project.root).toBe(root);
    const services = await project.services();
    expect(services.map((s) => s.name)).toEqual(['orders', 'users', 'web']);
    for (const service of services) await project.saveVersion(service);

    await write({ 'services/users/openapi.json': V2 });
    const { report, sources } = await project.check();
    expect(report.summary).toMatchObject({ services: 3, failed: 1 });
    expect(report.downstream).toMatchObject([{ provider: 'users', consumer: 'web', worst: 'breaking' }]);
    expect(sources.get('users')?.new.content).toContain('2.0.0');
    await expect(project.services(['nope*'])).rejects.toThrow(/No service matches/);
  });

  it('compares stored versions with each other', async () => {
    await write({
      'apicompare.config.json': { version: 1, services: [{ name: 'u', spec: 'a.json' }] },
      'a.json': V1,
    });
    const project = await Project.load({ cwd: root });
    const [service] = await project.services();
    await project.saveVersion(service!);
    await write({ 'a.json': V2 });
    await project.saveVersion(service!);
    const history = await project.history(service!);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      from: { label: '1.0.0' },
      to: { label: '2.0.0' },
      report: { passed: false },
    });
  });

  it('loads plugins and programmatic configurations', async () => {
    await write({
      'apicompare.config.mjs': `export default { version: 1, plugins: ['./plugin.mjs'], policy: 'house' };`,
      'plugin.mjs': `export default () => ({ name: 'house', policies: [{ name: 'house', rules: { 'response-*': 'compatible' } }] });`,
      'bad.mjs': 'export default 42;',
    });
    const project = await Project.load({ cwd: root });
    const report = await project.api.compare(JSON.stringify(V1), JSON.stringify(V2), project.settings());
    expect(report).toMatchObject({ passed: true, policy: 'house' });
    await write({ 'other.json': { version: 1, plugins: ['./bad.mjs'] } });
    await expect(Project.load({ cwd: root, config: 'other.json' })).rejects.toThrow(
      /does not export a plugin/,
    );
  });

  it('translates pointers into lines, also in referenced files', async () => {
    await write({
      'a.yaml': [
        'openapi: 3.0.3',
        'info: { title: T, version: "1" }',
        'paths:',
        '  /u:',
        '    get:',
        '      responses:',
        '        "200":',
        '          description: ok',
        '          content:',
        '            application/json:',
        '              schema:',
        '                $ref: user.yaml',
      ].join('\n'),
      'user.yaml': 'type: object\nproperties:\n  id:\n    type: string\n',
    });
    await write({ 'apicompare.config.json': { version: 1, services: [{ name: 'u', spec: 'a.yaml' }] } });
    const project = await Project.load({ cwd: root });
    await project.saveVersion((await project.services())[0]!);
    await write({ 'user.yaml': 'type: object\nproperties:\n  id:\n    type: integer\n' });
    const { report, sources } = await project.check();
    const change = report.services[0]!.report!.changes[0]!;
    expect(change.ruleId).toMatch(/^(response-)?type/);
    expect(createSourceLocator(sources)('u', change)).toMatchObject({ uri: 'user.yaml', line: 3 });
  });
});
