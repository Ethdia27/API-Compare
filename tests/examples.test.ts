/**
 * Guards the verdicts users see. A difference in `tests/golden` is a change in behaviour: review it, mention it
 * in the changelog, and accept it with `pnpm test -u`.
 */
import { type ComparisonReport, compareSpecs, Project } from '@apicompare/sdk';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { EXAMPLES } from './examples.js';

const lines = (report: ComparisonReport): string =>
  [
    `${report.passed ? 'passed' : 'failed'}, risk ${report.risk.score}, recommends a ${report.version.recommended} version`,
    ...report.changes.map(
      (c) =>
        `${c.compatibility.padEnd(12)}${c.severity.padEnd(9)}${String(c.risk.score).padStart(3)}  ${c.ruleId}\n` +
        `    ${c.path}: ${c.title}\n    ${c.affectedOperations.map((o) => `${o.label} (${o.compatibility})`).join(', ') || 'no operation'}`,
    ),
    '',
  ].join('\n');

const OPPOSITES = [
  ['added', 'removed'],
  ['became-required', 'became-optional'],
  ['tightened', 'relaxed'],
] as const;

function invert(code: string): string {
  for (const [a, b] of OPPOSITES) {
    if (code.endsWith(a)) return code.slice(0, -a.length) + b;
    if (code.endsWith(b)) return code.slice(0, -b.length) + a;
  }
  return code;
}

describe.each(EXAMPLES)('$name', ({ name, old, new: next, passes }) => {
  it('keeps its verdicts', async () => {
    const report = await compareSpecs(old, next);
    expect(report.passed).toBe(passes);
    await expect(lines(report)).toMatchFileSnapshot(`golden/${name}.txt`);
  });

  it('explains every change and every score', async () => {
    const { changes, risk } = await compareSpecs(old, next);
    expect(changes.length).toBeGreaterThan(0);
    for (const change of changes) {
      for (const { explanation } of change.assessments) expect(explanation).toMatch(/^[`"A-Z].*[.)]$/s);
      expect(change.risk.factors.reduce((sum, f) => sum + f.points, 0)).toBeCloseTo(change.risk.score, 0);
    }
    expect(risk.explanation).not.toBe('');
  });

  it('produces the same report every time', async () => {
    const [first, second] = [await compareSpecs(old, next), await compareSpecs(old, next)];
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });

  it('finds nothing when a version is compared with itself', async () => {
    for (const spec of [old, next]) expect((await compareSpecs(spec, spec)).changes).toEqual([]);
  });

  it('sees an addition where the opposite comparison sees a removal', async () => {
    const codes = async (a: typeof old, b: typeof old) =>
      (await compareSpecs(a, b)).changes.map((c) => c.code);
    expect((await codes(next, old)).map(invert).sort()).toEqual((await codes(old, next)).sort());
  });
});

/** Changes the order of object members everywhere. The order of lists can carry meaning and stays. */
function shuffle(value: unknown, next: () => number): unknown {
  if (Array.isArray(value)) return value.map((item) => shuffle(item, next));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .map(([key, item]) => [next(), key, shuffle(item, next)] as const)
      .sort(([a], [b]) => a - b)
      .map(([, key, item]) => [key, item]),
  );
}

it.each(EXAMPLES.filter((e) => /\.(json|yaml)$/.test(e.old.uri)))(
  '$name does not depend on the order in which things are written',
  async ({ old, new: next }) => {
    const expected = (await compareSpecs(old, next)).changes;
    await fc.assert(
      fc.asyncProperty(fc.integer(), async (seed) => {
        let state = seed;
        const random = (): number => {
          state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
          return state;
        };
        const mix = (spec: typeof old) => ({
          ...spec,
          content: JSON.stringify(shuffle(parse(spec.content), random)),
        });
        expect((await compareSpecs(mix(old), mix(next))).changes).toEqual(expected);
      }),
      { numRuns: 15 },
    );
  },
);

describe('the example projects', () => {
  const check = async (directory: string) => {
    const cwd = new URL(`../examples/${directory}/`, import.meta.url).pathname;
    return (await (await Project.load({ cwd })).check()).report;
  };

  it('workspace: judges each service by its own settings and finds the consumers', async () => {
    const report = await check('workspace');
    expect(report.services.map((s) => [s.name, s.status])).toEqual([
      ['orders', 'compared'],
      ['catalog', 'compared'],
      ['payments', 'compared'],
      ['storefront', 'compared'],
    ]);
    const [orders, catalog] = report.services.map((s) => s.report!);
    expect(catalog!.policy).toMatch(/^lenient/);
    expect(orders!.changes.filter((c) => c.suppression)).toHaveLength(1);
    const scopes = orders!.changes.filter((c) => c.ruleId === 'permissions-added');
    expect(new Set(scopes.map((c) => c.compatibility))).toEqual(new Set(['risky']));
    expect(orders!.changes.find((c) => c.path === 'Money › amount')?.annotations).toHaveLength(1);
    expect(report.downstream.map((d) => `${d.consumer} < ${d.provider}`)).toEqual([
      'storefront < catalog',
      'storefront < orders',
    ]);
  });

  it('plugin: reads its own format and applies its own rule', async () => {
    const { report } = (await check('plugin')).services[0]!;
    expect(report!.changes.map((c) => c.ruleId)).toEqual([
      'type-incompatible',
      'api-version-changed',
      'internal-field-removed',
    ]);
  });
});
