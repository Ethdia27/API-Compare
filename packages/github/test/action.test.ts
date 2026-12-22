import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { annotationCommand, outputBlock, runAction } from '@apicompare/github';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const examples = path.resolve(import.meta.dirname, '../../../examples/openapi');

let root: string;
let workspace: string;
let baseSha: string;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

/** A remote with a base commit and a pull request, and a shallow clone as `actions/checkout` makes it. */
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'apicompare-action-'));
  const remote = path.join(root, 'remote');
  await mkdir(path.join(remote, 'api'), { recursive: true });
  git(remote, 'init', '-q', '-b', 'main');
  git(remote, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  await copyFile(path.join(examples, 'orders-v1.yaml'), path.join(remote, 'api/openapi.yaml'));
  await writeFile(
    path.join(remote, 'api/apicompare.config.yaml'),
    'version: 1\nservices:\n  - { name: orders, spec: openapi.yaml }\n',
  );
  git(remote, 'add', '.');
  git(remote, 'commit', '-qm', 'base');
  baseSha = git(remote, 'rev-parse', 'HEAD');
  await copyFile(path.join(examples, 'orders-v2-breaking.yaml'), path.join(remote, 'api/openapi.yaml'));
  git(remote, 'commit', '-qam', 'change');
  workspace = path.join(root, 'workspace');
  git(root, 'clone', '-q', '--depth=1', `file://${remote}`, workspace);
  const event = { pull_request: { number: 7, base: { sha: baseSha } } };
  await writeFile(path.join(root, 'event.json'), JSON.stringify(event));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

interface Stored {
  id: number;
  body: string;
  user: { type: string; login: string };
}

/** Stands in for the GitHub API. */
function fakeGitHub(comments: Stored[], { denied = false } = {}) {
  const requests: string[] = [];
  const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const fake: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    requests.push(`${method} ${url.pathname}`);
    if (url.pathname === '/user' || (denied && method !== 'GET')) {
      return respond(403, { message: 'Resource not accessible by integration' });
    }
    if (method === 'GET') return respond(200, comments);
    const { body } = JSON.parse(String(init?.body));
    if (method === 'POST') {
      comments.push({ id: comments.length + 1, body, user: { type: 'Bot', login: 'github-actions[bot]' } });
    } else {
      const comment = comments.find((c) => url.pathname.endsWith(`/comments/${c.id}`));
      if (comment) comment.body = body;
    }
    return respond(200, {});
  };
  return { fetch: fake, requests };
}

async function action(
  inputs: Record<string, string>,
  fetcher?: typeof fetch,
  env: Record<string, string> = {},
) {
  let out = '';
  const code = await runAction({
    env: {
      GITHUB_WORKSPACE: workspace,
      GITHUB_EVENT_PATH: path.join(root, 'event.json'),
      GITHUB_REPOSITORY: 'acme/shop',
      GITHUB_STEP_SUMMARY: path.join(root, 'summary.md'),
      GITHUB_OUTPUT: path.join(root, 'output.txt'),
      'INPUT_WORKING-DIRECTORY': 'api',
      INPUT_TOKEN: 'secret-token',
      ...env,
      ...Object.fromEntries(Object.entries(inputs).map(([k, v]) => [`INPUT_${k.toUpperCase()}`, v])),
    },
    out: (text) => {
      out += text;
    },
    ...(fetcher && { fetch: fetcher }),
  });
  return { code, out };
}

describe('runAction', () => {
  it('compares a pull request with its base and reports everywhere', async () => {
    const comments: Stored[] = [];
    const { fetch } = fakeGitHub(comments);
    const { code, out } = await action({ 'report-html': 'out/report.html' }, fetch);
    expect(code).toBe(1);
    expect(out).toMatch(/::error file=api\/openapi\.yaml,line=\d+,title=/);
    expect(out.match(/^::error/gm)).toHaveLength(10);
    expect(comments).toHaveLength(1);
    expect(comments[0]!.body).toMatch(/^<!-- apicompare:default -->\n## ❌ API compatibility: 14 breaking/);
    expect(await readFile(path.join(root, 'summary.md'), 'utf8')).toContain('14 breaking changes');
    const output = await readFile(path.join(root, 'output.txt'), 'utf8');
    expect(output).toMatch(/breaking<<ghadelimiter_[\w-]+\n14\n/);
    expect(output).toContain(path.join(workspace, 'api/out/report.html'));
  });

  it('updates its own comment and leaves those of people alone', async () => {
    const marker = '<!-- apicompare:default -->';
    const comments: Stored[] = [{ id: 1, body: `${marker} fake`, user: { type: 'User', login: 'mallory' } }];
    const { fetch, requests } = fakeGitHub(comments);
    await action({}, fetch);
    await action({}, fetch);
    expect(requests.filter((r) => r.startsWith('PATCH'))).toEqual([]);
    await action({ policy: 'strict' }, fetch);
    expect(comments).toHaveLength(2);
    expect(comments[0]!.body).toBe(`${marker} fake`);
    expect(requests.filter((r) => r.startsWith('PATCH'))).toHaveLength(1);
  });

  it('does not fail when it may not comment', async () => {
    const { fetch } = fakeGitHub([], { denied: true });
    const { code, out } = await action({ 'fail-on': 'none' }, fetch);
    expect(code).toBe(0);
    expect(out).toContain('No comment was posted: Resource not accessible by integration');
    expect(out).not.toContain('secret-token');
  });

  it('works without a configuration file', async () => {
    const { fetch } = fakeGitHub([]);
    const inputs = { 'working-directory': '.', spec: 'api/openapi.yaml', name: 'Shop', comment: 'false' };
    const { code, out } = await action(inputs, fetch);
    expect(code).toBe(1);
    expect(out).toContain('Shop');
  });

  it('explains wrong inputs', async () => {
    expect((await action({ 'fail-on': 'always' })).out).toContain(
      '::error title=APICompare::The input "fail-on"',
    );
    expect((await action({ comment: 'yes' })).out).toContain('must be true or false');
    const outside = await action({ spec: 'openapi.yaml' }, undefined, { GITHUB_EVENT_PATH: '' });
    expect(outside).toMatchObject({ code: 1, out: expect.stringContaining('needs "against"') });
  });
});

describe('workflow commands', () => {
  it('cannot be extended through names in a specification', () => {
    const command = annotationCommand({
      level: 'error',
      title: 'a,line=1::b\n::set-env name=X::1',
      message: '100%\n::error::fake',
      file: 'a:b,c.yaml',
    });
    expect(command.split('\n')).toHaveLength(2);
    expect(command).toBe(
      '::error file=a%3Ab%2Cc.yaml,title=a%2Cline=1%3A%3Ab%0A%3A%3Aset-env name=X%3A%3A1::100%25%0A::error::fake\n',
    );
    expect(outputBlock({ a: 'x' })).not.toBe(outputBlock({ a: 'x' }));
  });
});

describe('bundle', () => {
  it('runs without installed packages', async () => {
    const bundle = path.join(root, 'isolated.mjs');
    await copyFile(path.resolve(import.meta.dirname, '../../../action/dist/index.mjs'), bundle);
    let output = '';
    try {
      output = execFileSync(process.execPath, [bundle], {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          HOME: root,
          GITHUB_WORKSPACE: workspace,
          GITHUB_EVENT_PATH: path.join(root, 'event.json'),
          'INPUT_WORKING-DIRECTORY': 'api',
          INPUT_COMMENT: 'false',
        },
      });
    } catch (error) {
      output = (error as { stdout: string }).stdout;
      expect((error as { status: number }).status).toBe(1);
    }
    expect(output).toContain('FAILED 14 breaking changes found');
  });
});
