/**
 * Checks verdicts against an independent implementation of JSON Schema.
 *
 * For random pairs of schemas the engine must never call a change harmless when a counter-example exists:
 *  - request:  a value that is valid under the old schema but not under the new one;
 *  - response: a value that is valid under the new schema but not under the old one.
 */
import { type Assessment, compareDocuments, type Direction } from '@apicompare/core';
import { jsonSchemaAdapter } from '@apicompare/json-schema';
import { defaultRules } from '@apicompare/rules';
import { Ajv2020 } from 'ajv/dist/2020.js';
import * as fc from 'fast-check';
import { expect, it } from 'vitest';

type Schema = { [key: string]: unknown };

const NAMES = ['a', 'b', 'c'] as const;
const WORDS = ['', 'x', 'yy', 'zzz', 'wwwww'];

const schema = fc.letrec<{ node: Schema; object: Schema }>((tie) => ({
  object: fc
    .record({
      properties: fc.dictionary(fc.constantFrom(...NAMES), tie('node'), { maxKeys: 3 }),
      required: fc.subarray([...NAMES]),
      closed: fc.boolean(),
    })
    .map(({ properties, required, closed }) => ({
      type: 'object',
      properties,
      required: required.filter((r) => Object.hasOwn(properties, r)),
      ...(closed && { additionalProperties: false }),
    })),
  node: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    fc.record({ min: fc.nat(3), max: fc.option(fc.nat(5), { nil: undefined }) }).map(({ min, max }) => ({
      type: 'string',
      ...(min > 0 && { minLength: min }),
      ...(max !== undefined && { maxLength: max }),
    })),
    fc
      .record({
        type: fc.constantFrom('integer', 'number'),
        minimum: fc.option(fc.integer({ min: -3, max: 3 }), { nil: undefined }),
        exclusiveMaximum: fc.option(fc.integer({ min: -3, max: 6 }), { nil: undefined }),
        multipleOf: fc.option(fc.constantFrom(1, 2, 3, 4), { nil: undefined }),
      })
      .map((s) => Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined))),
    fc.constant({ type: 'boolean' }),
    fc.constant({ type: ['string', 'null'] }),
    fc.constant({ type: 'null' }),
    fc.constant({}),
    fc.constant({ $ref: '#/$defs/Shared' }),
    fc
      .uniqueArray(fc.constantFrom('x', 'yy', 'zzz', 1, 2, null), { minLength: 1, maxLength: 4 })
      .map((values) => ({ enum: values })),
    fc
      .record({
        items: tie('node'),
        minItems: fc.nat(1),
        maxItems: fc.option(fc.integer({ min: 1, max: 3 }), { nil: undefined }),
      })
      .map(({ items, minItems, maxItems }) => ({
        type: 'array',
        items,
        minItems,
        ...(maxItems !== undefined && { maxItems }),
      })),
    tie('node').map((values) => ({ type: 'object', additionalProperties: values })),
    fc.array(tie('node'), { minLength: 1, maxLength: 3 }).map((anyOf) => ({ anyOf })),
    fc.array(tie('object'), { minLength: 1, maxLength: 2 }).map((members) => ({
      allOf: members.map(({ additionalProperties: _, ...rest }) => rest),
    })),
    tie('object'),
  ),
}));

/** Replaces one random subtree, so that most of the pair stays equal and compatible outcomes are common. */
function mutate(root: Schema, replacement: Schema, choice: number): Schema {
  const copy = structuredClone(root);
  const slots: [Record<string, unknown> | unknown[], string | number][] = [];
  const visit = (node: Schema): void => {
    const child = (holder: Record<string, unknown> | unknown[], key: string | number): void => {
      slots.push([holder, key]);
      visit((holder as Record<string | number, Schema>)[key]!);
    };
    const properties = node.properties as Record<string, unknown> | undefined;
    for (const key of Object.keys(properties ?? {})) child(properties!, key);
    for (const key of ['items', 'additionalProperties']) {
      if (typeof node[key] === 'object') child(node, key);
    }
    (node.anyOf as unknown[] | undefined)?.forEach((_, i, all) => child(all, i));
  };
  const holder = { root: copy };
  slots.push([holder, 'root']);
  visit(copy);
  const [target, key] = slots[choice % slots.length]!;
  (target as Record<string | number, unknown>)[key] = replacement;
  return holder.root;
}

/** Values near the boundaries of a schema: mostly valid, never using undeclared property names. */
function sample(node: Schema | boolean, shared: Schema, rng: () => number, depth = 0): unknown {
  if (typeof node === 'boolean' || depth > 6) return null;
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rng() * items.length)]!;
  if (node.$ref) return sample(shared, shared, rng, depth + 1);
  if (Array.isArray(node.enum)) return pick(node.enum);
  if (Array.isArray(node.anyOf)) return sample(pick(node.anyOf as Schema[]), shared, rng, depth + 1);
  if (Array.isArray(node.allOf)) {
    return Object.assign({}, ...(node.allOf as Schema[]).map((m) => sample(m, shared, rng, depth + 1)));
  }
  const type = Array.isArray(node.type) ? pick(node.type as string[]) : node.type;
  switch (type) {
    case 'string':
      return pick(WORDS);
    case 'integer':
      return Math.floor(rng() * 14) - 5;
    case 'number':
      return Math.floor(rng() * 28) / 2 - 5;
    case 'boolean':
      return rng() < 0.5;
    case 'null':
      return null;
    case 'array':
      return Array.from({ length: Math.floor(rng() * 4) }, () =>
        sample(node.items as Schema, shared, rng, depth + 1),
      );
    case 'object': {
      const result: Record<string, unknown> = {};
      const required = new Set((node.required as string[]) ?? []);
      for (const [name, value] of Object.entries((node.properties as Record<string, Schema>) ?? {})) {
        if (required.has(name) || rng() < 0.6) result[name] = sample(value, shared, rng, depth + 1);
      }
      if (typeof node.additionalProperties === 'object') {
        for (const name of NAMES) {
          if (rng() < 0.4) result[name] = sample(node.additionalProperties as Schema, shared, rng, depth + 1);
        }
      }
      return result;
    }
    default:
      return pick([null, 1, 'x', true, [], {}, 1.5, 'zzz']);
  }
}

function isAnything(node: unknown): boolean {
  if (typeof node !== 'object' || node === null) return node === true;
  const { anyOf } = node as { anyOf?: unknown[] };
  return Object.keys(node).length === 0 || (anyOf?.length === 1 && isAnything(anyOf[0]));
}

/**
 * Rejects fields the schema does not declare. Adding an optional field to an open object counts as compatible
 * although a client could already be sending something else under that name; every API guideline assumes that
 * clients do not. The oracle makes the same assumption by only considering values made of declared fields.
 */
function close(node: unknown, member = false): unknown {
  if (Array.isArray(node)) return node.map((n) => close(n));
  if (typeof node !== 'object' || node === null) return node;
  const result: Schema = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === 'enum' || key === 'required') result[key] = value;
    else if (key === 'allOf') result[key] = (value as unknown[]).map((m) => close(m, true));
    else if (key === 'properties' || key === '$defs') {
      result[key] = Object.fromEntries(Object.entries(value as object).map(([k, v]) => [k, close(v)]));
    } else result[key] = close(value);
  }
  if (result.allOf) result.unevaluatedProperties = false;
  else if (result.type === 'object' && !member && isAnything((node as Schema).additionalProperties ?? true)) {
    result.additionalProperties = false;
  }
  return result;
}

/** Clients are expected to tolerate unknown response fields, so the old response schema is opened up. */
function open(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(open);
  if (typeof node !== 'object' || node === null) return node;
  return Object.fromEntries(
    Object.entries(node)
      .filter(([k, v]) => !(k === 'additionalProperties' && v === false))
      .map(([k, v]) => [k, k === 'enum' ? v : open(v)]),
  );
}

const isHarmless = (a: Assessment): boolean =>
  a.compatibility === 'compatible' || a.compatibility === 'behavioural';

async function assessments(before: Schema, after: Schema): Promise<Record<Direction, Assessment[]>> {
  const parse = (s: Schema) => jsonSchemaAdapter.parse({ content: JSON.stringify(s) }, {});
  const report = compareDocuments(await parse(before), await parse(after), { rules: defaultRules });
  const all = report.changes.flatMap((c) => c.assessments);
  // A verdict without a direction, such as a removed schema, concerns both.
  const towards = (direction: Direction) => all.filter((a) => (a.direction ?? direction) === direction);
  return { input: towards('input'), output: towards('output') };
}

function mulberry(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

it('never calls a change harmless when a counter-example exists', { timeout: 60_000 }, async () => {
  const outcomes = { harmless: 0, harmful: 0 };
  await fc.assert(
    fc.asyncProperty(
      schema.node,
      schema.node,
      schema.object,
      schema.node,
      fc.nat(),
      fc.boolean(),
      async (base, replacement, shared, sharedReplacement, choice, mutateShared) => {
        const newShared = mutateShared ? mutate(shared, sharedReplacement, choice) : shared;
        const newBase = mutateShared ? base : mutate(base, replacement, choice);
        // A shared schema that refers to itself is legal but has no finite sample, so refs stay at the root.
        const inline = (s: Schema): Schema =>
          JSON.parse(JSON.stringify(s).replaceAll('{"$ref":"#/$defs/Shared"}', '{}'));
        const before = { ...base, $defs: { Shared: inline(shared) } };
        const after = { ...newBase, $defs: { Shared: inline(newShared) } };
        const found = await assessments(before, after);

        const ajv = new Ajv2020({ strict: false, logger: false });
        const oldRequest = ajv.compile(close(before) as Schema);
        const newRequest = ajv.compile(after);
        const newResponse = ajv.compile(close(after) as Schema);
        const oldResponse = ajv.compile(open(before) as Schema);
        const rng = mulberry(choice);
        for (const direction of ['input', 'output'] as const) {
          if (!found[direction].every(isHarmless)) {
            outcomes.harmful++;
            continue;
          }
          outcomes.harmless++;
          const [from, defs] = direction === 'input' ? [base, inline(shared)] : [newBase, inline(newShared)];
          for (let i = 0; i < 40; i++) {
            const value = sample(from, defs, rng);
            const valid = direction === 'input' ? oldRequest(value) : newResponse(value);
            if (!valid) continue;
            const accepted = direction === 'input' ? newRequest(value) : oldResponse(value);
            expect(accepted, `${direction}: ${JSON.stringify(value)}`).toBe(true);
          }
        }
      },
    ),
    { numRuns: Number(process.env.ORACLE_RUNS ?? 1000), plugins: [fc.interruptAfterTimeLimit(45_000)] },
  );
  // Guards against a vacuous test in which everything is reported as breaking.
  expect(outcomes.harmless).toBeGreaterThan(300);
  expect(outcomes.harmful).toBeGreaterThan(300);
});
