import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Io, run } from '@apicompare/cli';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const examples = path.resolve(import.meta.dirname, '../../../examples');
let cwd: string;
let out: string;
let err: string;

beforeEach(async () => {
  cwd = await mkdtemp(path.join(tmpdir(), 'apicompare-cli-'));
});

afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
});

async function cli(args: string[], io: Partial<Io> = {}): Promise<number> {
  out = '';
  err = '';
  return run(args, {
    cwd,
    env: {},
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
    interactive: false,
    width: 100,
    ...io,
  });
}

const V1 = path.join(examples, 'openapi/orders-v1.yaml');
const COMPATIBLE = path.join(examples, 'openapi/orders-v1.5-compatible.yaml');
const BREAKING = path.join(examples, 'openapi/orders-v2-breaking.yaml');

describe('diff', () => {
  it('uses the exit code for the verdict', async () => {
    expect(await cli(['diff', V1, COMPATIBLE])).toBe(0);
    expect(out).toContain('PASSED');
    expect(await cli(['diff', V1, BREAKING])).toBe(1);
    expect(out).toContain('FAILED');
    expect(await cli(['diff', V1, 'missing.yaml'])).toBe(2);
    expect(err).toBe('error: missing.yaml does not exist.\n');
  });

  it('honours thresholds given on the command line', async () => {
    expect(await cli(['diff', V1, BREAKING, '--fail-on', 'none'])).toBe(0);
    expect(await cli(['diff', V1, BREAKING, '--fail-on', 'none', '--max-risk', '50'])).toBe(1);
    expect(out).toContain('Risk score 100 exceeds the limit of 50.');
  });

  it('prints machine-readable output without anything else', async () => {
    await cli(['diff', V1, BREAKING, '-f', 'json']);
    expect(JSON.parse(out)).toMatchObject({ schemaVersion: '1.0', passed: false });
    expect(err).toBe('');
  });

  it('writes several reports in one run', async () => {
    const code = await cli([
      'diff',
      V1,
      BREAKING,
      '-o',
      'r/report.html',
      '--report',
      'r/a.sarif',
      '--report',
      'junit=r/b.xml',
    ]);
    expect(code).toBe(1);
    expect(out).toBe('');
    expect(await readFile(path.join(cwd, 'r/report.html'), 'utf8')).toContain('<!doctype html>');
    const sarif = JSON.parse(await readFile(path.join(cwd, 'r/a.sarif'), 'utf8'));
    expect(
      sarif.runs[0].results.some(
        (r: { locations: { physicalLocation: { region: { startLine: number } } }[] }) =>
          r.locations[0]!.physicalLocation.region.startLine > 1,
      ),
    ).toBe(true);
    expect(await readFile(path.join(cwd, 'r/b.xml'), 'utf8')).toContain('<testsuites');
  });

  it('uses colours on terminals only, and respects NO_COLOR', async () => {
    const coloured = () => out.includes('\u001b[');
    await cli(['diff', V1, BREAKING]);
    expect(coloured()).toBe(false);
    await cli(['diff', V1, BREAKING], { interactive: true });
    expect(coloured()).toBe(true);
    await cli(['diff', V1, BREAKING], { interactive: true, env: { NO_COLOR: '1' } });
    expect(coloured()).toBe(false);
    await cli(['--no-color', 'diff', V1, BREAKING], { interactive: true });
    expect(coloured()).toBe(false);
  });

  it('explains wrong usage', async () => {
    expect(await cli(['diff', V1])).toBe(2);
    expect(err).toContain("missing required argument 'new'");
    expect(await cli(['diff', V1, V1, '--fail-on', 'everything'])).toBe(2);
    expect(await cli(['diff', V1, path.join(examples, 'graphql/catalog-v1.graphql')])).toBe(2);
    expect(err).toContain('Versions in different formats cannot be compared');
  });
});

describe('project workflow', () => {
  const copy = async (from: string) => writeFile(path.join(cwd, 'openapi.yaml'), await readFile(from));

  it('goes from init to a gated, reviewed change', async () => {
    await copy(V1);
    expect(await cli(['check'])).toBe(2);
    expect(err).toContain('apicompare init');

    expect(await cli(['init'])).toBe(0);
    expect(await cli(['init'])).toBe(2);
    const config = await readFile(path.join(cwd, 'apicompare.config.yaml'), 'utf8');
    expect(config).toContain('spec: "openapi.yaml"');

    expect(await cli(['check'])).toBe(0);
    expect(out).toContain('There is no baseline yet.');
    expect(await cli(['baseline', 'save'])).toBe(0);
    expect(out).toContain('saved 1.4.0');
    expect(await cli(['check', '-q'])).toBe(0);
    expect(out).toBe('');

    await copy(BREAKING);
    expect(await cli(['check', '-f', 'json'])).toBe(1);
    const breaking = JSON.parse(out).services[0].report.changes.filter(
      (c: { compatibility: string }) => c.compatibility === 'breaking',
    );
    for (const { id } of breaking) {
      expect(
        await cli(['accept', id, '--reason', 'Agreed with all consumers.', '--expires', '2999-01-01']),
      ).toBe(0);
    }
    expect(await readFile(path.join(cwd, 'apicompare.config.yaml'), 'utf8')).toContain(
      `ignore:\n  - match:\n      id: ${breaking[0].id}\n    reason: Agreed with all consumers.\n`,
    );
    expect(await cli(['check'])).toBe(0);
    expect(out).toContain(`Accepted (${breaking.length})`);

    expect(await cli(['baseline', 'save'])).toBe(0);
    expect(await cli(['baseline', 'list'])).toBe(0);
    expect(out).toMatch(/\* {2}1\.6\.0/);
    expect(await cli(['history', 'openapi'])).toBe(0);
    expect(out).toMatch(/1\.4\.0 → 1\.6\.0/);
    expect(await cli(['baseline', 'use', 'openapi', '1.4.0'])).toBe(0);
    expect(await cli(['baseline', 'remove', 'openapi', '1.6.0'])).toBe(0);
  });

  it('separates failed comparisons from failed checks', async () => {
    await writeFile(
      path.join(cwd, 'apicompare.config.yaml'),
      'version: 1\nservices:\n  - { name: a, spec: missing.yaml }\n',
    );
    expect(await cli(['check'])).toBe(2);
    expect(out).toContain('missing.yaml does not exist');
  });

  it('reports an invalid configuration with positions', async () => {
    await writeFile(path.join(cwd, 'apicompare.config.yaml'), 'version: 1\nservices:\n  - name: a\n');
    expect(await cli(['check'])).toBe(2);
    expect(err).toContain('services[0].spec');
  });
});

describe('inspection', () => {
  it('validates specifications', async () => {
    await writeFile(
      path.join(cwd, 'bad.yaml'),
      'openapi: 3.0.0\ninfo: {title: T, version: "1"}\npaths: {/a: {$ref: "#/x"}}\n',
    );
    await writeFile(path.join(cwd, 'syntax.yaml'), 'openapi: 3.0.0\n  bad: [');
    expect(await cli(['validate', V1, 'bad.yaml', 'syntax.yaml'])).toBe(1);
    expect(out).toContain(`✔ ${V1}`);
    expect(out).toContain('✖ bad.yaml');
    expect(out).toContain('✖ syntax.yaml');
  });

  it('shows operations and what depends on a type', async () => {
    expect(await cli(['inspect', V1])).toBe(0);
    expect(out).toMatch(/DELETE \/orders\/\{orderId\} +deprecated/);
    expect(await cli(['impact', V1, 'Money'])).toBe(0);
    expect(out).toContain('GET /orders/{orderId}/receipt');
    expect(await cli(['impact', V1, 'Nope'])).toBe(2);
  });

  it('documents rules, policies and the configuration', async () => {
    expect(await cli(['rules'])).toBe(0);
    expect(out).toContain('endpoint-removed');
    expect(await cli(['rules', 'endpoint-removed'])).toBe(0);
    expect(out).toContain('breaking, critical severity');
    expect(await cli(['policies'])).toBe(0);
    expect(out).toContain('protobuf-wire');
    expect(await cli(['config-schema'])).toBe(0);
    expect(JSON.parse(out)).toHaveProperty('properties.services');
  });

  it('answers --help and --version on standard output', async () => {
    expect(await cli(['--version'])).toBe(0);
    expect(out).toMatch(/^\d+\.\d+\.\d+/);
    expect(await cli(['diff', '--help'])).toBe(0);
    expect(out).toContain('git:<ref>:<path>');
  });
});
