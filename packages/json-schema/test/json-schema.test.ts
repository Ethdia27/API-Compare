import { compareDocuments, SpecParseError } from '@apicompare/core';
import { createLocator, DocumentSet, jsonSchemaAdapter, resolveUri } from '@apicompare/json-schema';
import { defaultRules, strictPolicy } from '@apicompare/rules';
import { describe, expect, it } from 'vitest';

const parse = (schema: unknown, context = {}) =>
  jsonSchemaAdapter.parse({ content: JSON.stringify(schema) }, context);
const diff = async (before: unknown, after: unknown, context = {}) =>
  compareDocuments(await parse(before, context), await parse(after, context), { rules: defaultRules });

describe('json schema adapter', () => {
  it('compares a standalone schema for writers and readers', async () => {
    const report = await diff(
      { type: 'object', properties: { a: { type: 'string' } } },
      { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
    );
    expect(report.changes).toMatchObject([
      {
        path: '(root) › a',
        compatibility: 'breaking',
        assessments: [{ direction: 'input' }, { direction: 'output', compatibility: 'compatible' }],
      },
    ]);
  });

  it('judges a field added to a closed response by the policy', async () => {
    const closed = (...names: string[]) => ({
      type: 'object',
      properties: Object.fromEntries(names.map((n) => [n, { type: 'string' }])),
      additionalProperties: false,
    });
    const context = { schemaDirections: ['output' as const] };
    const [before, after] = [await parse(closed('a'), context), await parse(closed('a', 'b'), context)];
    const verdict = (options = {}) =>
      compareDocuments(before, after, { rules: defaultRules, ...options }).changes.map((c) => [
        c.ruleId,
        c.compatibility,
      ]);
    expect(verdict()).toEqual([['response-field-added-to-closed-type', 'compatible']]);
    expect(verdict({ policy: strictPolicy })).toEqual([['response-field-added-to-closed-type', 'breaking']]);
  });

  describe('combining a reference with other schemas in allOf', () => {
    const shared = (type: object) => ({ $defs: { X: { type: 'object', ...type } } });
    const X = { $ref: '#/$defs/X' };
    const object = { type: 'object', properties: { b: { type: 'string' } } };
    const rules = async (before: object, after: object) =>
      (await diff(before, after, { schemaDirections: ['output'] })).changes
        .filter((c) => c.compatibility !== 'compatible')
        .map((c) => c.ruleId);

    it('notices that only null is left, but was not accepted before', async () => {
      const document = (type: object) => ({
        ...shared(type),
        allOf: [
          { type: 'object', properties: { p: X } },
          { type: 'object', properties: { p: { type: 'null' } } },
        ],
      });
      expect(await rules(document({}), document({ type: ['string', 'null'] }))).not.toEqual([]);
      expect(await rules(document({}), document({}))).toEqual([]);
    });

    it('keeps constraints the model cannot express that stand next to the reference', async () => {
      const document = (name: string) => ({
        ...shared({}),
        allOf: [{ ...X, not: { required: [name] } }, object],
      });
      expect(await rules(document('y'), document('z'))).toEqual(['unsupported-constraint-changed']);
    });
  });

  it('can be told which way the data flows', async () => {
    const [before, after] = [{ enum: ['a'] }, { enum: ['a', 'b'] }];
    expect((await diff(before, after, { schemaDirections: ['input'] })).summary.compatibility.risky).toBe(0);
    expect((await diff(before, after, { schemaDirections: ['output'] })).summary.compatibility.risky).toBe(1);
  });

  it('treats a file of definitions as a library', async () => {
    const library = (type: string) => ({ $defs: { Id: { type }, Other: { type: 'string' } } });
    const report = await diff(library('string'), library('integer'));
    expect(report.changes.map((c) => [c.path, c.compatibility])).toEqual([['Id', 'breaking']]);
  });

  it('resolves anchors, embedded ids and recursion', async () => {
    const document = await parse({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: { a: { $ref: '#point' }, b: { $ref: 'https://x.test/embedded' }, self: { $ref: '#' } },
      $defs: {
        P: { $anchor: 'point', type: 'number' },
        E: { $id: 'https://x.test/embedded', type: 'boolean' },
      },
    });
    expect(document.diagnostics).toEqual([]);
    const root = document.types.find((t) => t.name === '(root)')!.type;
    expect(root).toMatchObject({
      properties: [{ type: { name: 'P' } }, { type: { name: 'E' } }, { type: { name: '(root)' } }],
    });
  });

  it('normalises tuples of all drafts', async () => {
    const items = [{ type: 'string' }, { type: 'integer' }];
    const report = await diff(
      { $schema: 'http://json-schema.org/draft-07/schema#', type: 'array', items, additionalItems: false },
      { type: 'array', prefixItems: items, items: false },
    );
    expect(report.changes).toEqual([]);
  });

  it('records invalid parts without giving up', async () => {
    const document = await parse({
      type: 'object',
      properties: { a: 5, b: { type: 'strng' }, c: { type: 'string' } },
    });
    expect(document.diagnostics).toMatchObject([
      { code: 'invalid-schema', pointer: '#/properties/a' },
      { code: 'invalid-type', pointer: '#/properties/b' },
    ]);
  });

  it('is immune to property names that exist on every object', async () => {
    const schema = JSON.parse(
      '{"type":"object","properties":{"__proto__":{"type":"string"},"constructor":{"type":"string"}}}',
    );
    const document = await parse(schema);
    const root = document.types[0]!.type;
    expect(root.kind === 'object' && root.properties.map((p) => p.name)).toEqual([
      '__proto__',
      'constructor',
    ]);
    expect(({} as Record<string, unknown>).type).toBeUndefined();
  });
});

describe('malformed and hostile input', () => {
  it.each([
    ['empty', ''],
    ['whitespace', '  \n '],
    ['a number', '42'],
    ['a list', '[1]'],
    ['broken JSON', '{"type": '],
    ['a tab in YAML', 'type:\n\t- string'],
    ['duplicate keys', 'type: string\ntype: integer'],
  ])('rejects %s', async (_name, content) => {
    await expect(jsonSchemaAdapter.parse({ content }, {})).rejects.toThrow(SpecParseError);
  });

  it('reports the line of a syntax error', async () => {
    const error = await jsonSchemaAdapter
      .parse({ content: 'type: object\nproperties: [\n' }, {})
      .catch((e) => e);
    expect(error.diagnostics[0].line).toBeGreaterThanOrEqual(2);
  });

  it('refuses excessive nesting instead of overflowing the stack', async () => {
    const content = `${'{"items":'.repeat(100_000)}{}${'}'.repeat(100_000)}`;
    await expect(jsonSchemaAdapter.parse({ content }, {})).rejects.toThrow('nested deeper');
  });

  it('refuses alias bombs', async () => {
    const lines = ['a: &a [x,x,x,x,x,x,x,x,x]'];
    for (let i = 1; i < 12; i++) {
      const previous = String.fromCharCode(96 + i);
      const name = String.fromCharCode(97 + i);
      lines.push(`${name}: &${name} [${Array(9).fill(`*${previous}`).join(',')}]`);
    }
    await expect(jsonSchemaAdapter.parse({ content: lines.join('\n') }, {})).rejects.toThrow(SpecParseError);
  });

  it('detects formats in linear time', () => {
    const started = performance.now();
    jsonSchemaAdapter.detect({ content: '\n'.repeat(2_000_000) });
    jsonSchemaAdapter.detect({ content: ' '.repeat(2_000_000) });
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('types that refer to each other', () => {
  const definitions = {
    Base: { type: 'object', properties: { owner: { $ref: '#/$defs/Child' } } },
    Child: { allOf: [{ $ref: '#/$defs/Base' }], properties: { name: { type: 'string' } } },
  };

  it('are converted alike whichever comes first', async () => {
    const reversed = Object.fromEntries(Object.entries(definitions).reverse());
    const [a, b] = [await parse({ $defs: definitions }), await parse({ $defs: reversed })];
    const byName = (document: typeof a) => Object.fromEntries(document.types.map((t) => [t.name, t.type]));
    expect(byName(b)).toEqual(byName(a));
    expect(byName(a).Child).toMatchObject({ kind: 'object', composedOf: ['Base'] });
  });

  it('may inherit from each other without ending in a loop', async () => {
    const cycle = {
      A: { allOf: [{ $ref: '#/$defs/B' }], properties: { a: { type: 'string' } } },
      B: { allOf: [{ $ref: '#/$defs/A' }], properties: { b: { type: 'string' } } },
    };
    expect((await parse({ $defs: cycle })).types.map((t) => t.name).sort()).toContain('A');
    expect((await diff({ $defs: cycle }, { $defs: cycle })).changes).toEqual([]);
  });
});

describe('documents', () => {
  it.each([
    ['a/b.yaml', './c.yaml', 'a/c.yaml'],
    ['a/b.yaml', '../c.yaml', 'c.yaml'],
    ['b.yaml', '../c.yaml', '../c.yaml'],
    ['/x/b.yaml', '../../../c.yaml', '/c.yaml'],
    ['https://x.test/a/b.yaml', '../c.yaml', 'https://x.test/c.yaml'],
    ['a/b.yaml', 'https://x.test/c.yaml', 'https://x.test/c.yaml'],
    ['', 'c.yaml', 'c.yaml'],
  ])('resolveUri(%s, %s) is %s', (base, reference, expected) => {
    expect(resolveUri(base, reference)).toBe(expected);
  });

  it('finds the line of a pointer in YAML and JSON', () => {
    const yaml = 'paths:\n  /a/b:\n    get:\n      tags: [x]\n';
    expect(createLocator(yaml)('/paths/~1a~1b/get')).toEqual({ line: 3, column: 5 });
    expect(createLocator(yaml)('/paths/~1a~1b/missing')).toEqual({ line: 2, column: 3 });
    expect(createLocator('{\n "a": {\n  "b": 1\n }\n}')('/a/b')).toEqual({ line: 3, column: 3 });
  });

  it('does not load references that only occur in examples', async () => {
    const set = await DocumentSet.load(
      {
        content: JSON.stringify({ example: { $ref: 'x.json' }, properties: { example: { $ref: 'y.json' } } }),
      },
      {},
    );
    expect(set.diagnostics.map((d) => d.pointer)).toEqual(['#/properties/example']);
  });
});
