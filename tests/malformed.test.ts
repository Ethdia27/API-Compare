/**
 * Specifications come from other people's tools. Whatever is in a file, parsing either works or fails with an
 * error that says so; it never crashes, hangs or produces a document the engine cannot handle.
 */
import { REPORT_FORMATS, renderReport } from '@apicompare/reporters';
import { ComparisonError, compareSpecs, type SpecBundle, SpecParseError } from '@apicompare/sdk';
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import { EXAMPLES } from './examples.js';

const JUNK = [
  '',
  '\u0000',
  '{',
  '}',
  '[',
  '"',
  "'",
  ':',
  '- ',
  '&a ',
  '*a',
  '!!',
  '$ref',
  '#/',
  '\n\n',
  '\ud800',
  '999999999999999999999',
  'null',
  '__proto__',
  '()',
  '<<<',
  '/*',
];
const VALUES: unknown[] = [
  null,
  true,
  0,
  -1,
  1e308,
  '',
  'x',
  [],
  {},
  [null],
  [[]],
  { $ref: '#' },
  { $ref: '#/nope' },
  { $ref: 7 },
  { type: 'nope' },
  { type: [] },
  { allOf: [{}] },
  { __proto__x: 1 },
];

async function survives(old: SpecBundle, next: SpecBundle): Promise<void> {
  try {
    const report = await compareSpecs(old, next);
    for (const format of REPORT_FORMATS) expect(typeof renderReport(report, format)).toBe('string');
  } catch (error) {
    if (!(error instanceof SpecParseError || error instanceof ComparisonError)) throw error;
    expect(error.message).not.toBe('');
  }
}

const limits = {
  numRuns: Number(process.env.FUZZ_RUNS ?? 120),
  plugins: [fc.interruptAfterTimeLimit(12_000)],
};

it.concurrent.each(EXAMPLES)(
  '$name survives damaged text',
  async ({ old }) => {
    const edit = fc.record({
      at: fc.nat(old.content.length),
      remove: fc.oneof(fc.nat(3), fc.nat(400)),
      insert: fc.oneof(fc.constantFrom(...JUNK), fc.string({ maxLength: 8, unit: 'binary' })),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(edit, { minLength: 1, maxLength: 4 }), async (edits) => {
        let content = old.content;
        for (const { at, remove, insert } of edits) {
          content = content.slice(0, at) + insert + content.slice(at + remove);
        }
        await survives(old, { ...old, content });
      }),
      limits,
    );
  },
  30_000,
);

/** Every place in a document, as a function that puts something else there. */
function places(
  value: unknown,
  replace: (item: unknown) => unknown,
  found: ((item: unknown) => unknown)[],
): void {
  found.push(replace);
  if (Array.isArray(value)) {
    value.forEach((item, i) => {
      places(item, (x) => replace(value.with(i, x)), found);
    });
  } else if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      places(item, (x) => replace({ ...value, [key]: x }), found);
    }
  }
}

it.concurrent.each(EXAMPLES.filter((e) => /\.(json|yaml)$/.test(e.old.uri)))(
  '$name survives values of the wrong type',
  async ({ old, new: next }) => {
    const all: ((item: unknown) => unknown)[] = [];
    places(parse(next.content), (x) => x, all);
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...all), fc.constantFrom(...VALUES), async (replace, value) => {
        await survives(old, { ...next, content: JSON.stringify(replace(value)) });
      }),
      limits,
    );
  },
  30_000,
);

it('refuses what is no specification at all', async () => {
  for (const content of ['', ' ', '42', 'hello', '[]', '{}', '\u0000\u0001', '<html></html>']) {
    await expect(compareSpecs({ content, uri: 'x' }, { content, uri: 'x' })).rejects.toThrow(SpecParseError);
  }
});

it('stops aliases from expanding a small file into a huge one', async () => {
  const levels = Array.from(
    { length: 30 },
    (_, i) => `l${i + 1}: &l${i + 1} [${Array(9).fill(`*l${i}`).join(', ')}]`,
  );
  const content = `openapi: 3.1.0\nl0: &l0 [x]\n${levels.join('\n')}`;
  const started = performance.now();
  await expect(compareSpecs({ content, uri: 'a.yaml' }, { content, uri: 'a.yaml' })).rejects.toThrow(
    SpecParseError,
  );
  expect(performance.now() - started).toBeLessThan(2000);
});
