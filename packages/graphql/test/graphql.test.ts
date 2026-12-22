import { type ApiDocument, type ComparisonReport, compareDocuments, SpecParseError } from '@apicompare/core';
import { graphqlAdapter } from '@apicompare/graphql';
import { defaultRules } from '@apicompare/rules';
import * as fc from 'fast-check';
import { buildSchema, findBreakingChanges, findDangerousChanges, introspectionFromSchema } from 'graphql';
import { describe, expect, it } from 'vitest';

const parse = (content: string) => graphqlAdapter.parse({ content, uri: 'schema.graphql' }, {});

async function compare(before: string, after: string): Promise<ComparisonReport> {
  return compareDocuments(await parse(before), await parse(after), { rules: defaultRules });
}

const rulesOf = (report: ComparisonReport) => report.changes.map((c) => c.ruleId).sort();

describe('graphql adapter', () => {
  it('reads operations, arguments, nullability and descriptions', async () => {
    const document = await parse(`
      "Shop API"
      schema { query: RootQuery }
      type RootQuery {
        "Finds a product"
        product(id: ID!, currency: Currency = EUR): Product
        products(tags: [String!]): [Product!]! @deprecated(reason: "use search")
      }
      enum Currency { EUR USD @deprecated }
      type Product { id: ID!, price(in: Currency): Float }
    `);
    expect(document.info.title).toBe('Shop API');
    expect(document.operations.map((o) => [o.id, o.kind, o.deprecated])).toEqual([
      ['Query.product', 'query', false],
      ['Query.products', 'query', true],
    ]);
    expect(document.operations[0]!.parameters).toMatchObject([
      { name: 'id', required: true, type: { scalar: 'string', name: 'ID' } },
      { name: 'currency', required: false, type: { kind: 'ref', name: 'Currency', default: 'EUR' } },
    ]);
    expect(document.operations[1]!.responses[0]!.content[0]!.type).toEqual({
      kind: 'array',
      items: { kind: 'ref', name: 'Product' },
    });
    expect(document.diagnostics).toEqual([]);
  });

  it('accepts introspection results', async () => {
    const sdl = 'type Query { user(id: ID!): User } type User { id: ID!, name: String }';
    const json = JSON.stringify({ data: introspectionFromSchema(buildSchema(sdl)) });
    expect(graphqlAdapter.detect({ content: json })).toBeGreaterThan(0.9);
    const report = compareDocuments(await parse(sdl), await graphqlAdapter.parse({ content: json }, {}), {
      rules: defaultRules,
    });
    expect(report.changes).toEqual([]);
  });

  it('accepts subgraph schemas with gateway directives', async () => {
    const document = await parse('type Query { me: User } type User @key(fields: "id") { id: ID! }');
    expect(document.diagnostics.map((d) => d.code)).toEqual(['unknown-directive']);
  });

  it.each(['type Query {', 'type Query { a: Missing }', '{"__schema": 5}', '{"__schema"'])(
    'rejects %s with a helpful error',
    async (content) => {
      await expect(parse(content)).rejects.toThrow(SpecParseError);
    },
  );
});

describe('graphql compatibility', () => {
  it('attributes a change in an implementing type to operations that return the interface', async () => {
    const schema = (field: string) => `
      type Query { node(id: ID!): Node }
      interface Node { id: ID! }
      type User implements Node { id: ID! ${field} }`;
    const report = await compare(schema('email: String'), schema(''));
    expect(report.changes).toMatchObject([
      { path: 'User › email', compatibility: 'breaking', affectedOperations: [{ label: 'Query.node' }] },
    ]);
  });

  it('reports an input that became mandatory once', async () => {
    const report = await compare('type Query { a(x: Int): Int }', 'type Query { a(x: Int!): Int }');
    expect(rulesOf(report)).toEqual(['parameter-became-required']);
  });

  it('compares arguments of nested fields as input', async () => {
    const schema = (args: string) => `type Query { u: U } type U { posts${args}: [String] }`;
    const report = await compare(schema(''), schema('(first: Int!)'));
    expect(report.changes).toMatchObject([
      { ruleId: 'required-parameter-added', path: 'U › posts(first)', directions: ['input'] },
    ]);
  });
});

/** Random schemas that share names, so that every kind of change occurs regularly. */
const arbitrarySchema = (() => {
  const maybe = (text: string) => fc.boolean().map((b) => (b ? text : ''));
  const wrap = (name: fc.Arbitrary<string>) =>
    fc
      .tuple(name, fc.boolean(), fc.boolean(), fc.boolean())
      .map(([n, inner, isList, outer]) =>
        isList ? `[${n}${inner ? '!' : ''}]${outer ? '!' : ''}` : `${n}${outer ? '!' : ''}`,
      );
  const output = wrap(fc.constantFrom('Int', 'String', 'ID', 'Color', 'User', 'Pet', 'Node', 'Url'));
  const input = wrap(fc.constantFrom('Int', 'Float', 'String', 'Color', 'Filter'));
  const args = fc
    .uniqueArray(fc.tuple(fc.constantFrom('x', 'y'), input), { selector: ([n]) => n, maxLength: 2 })
    .map((list) => (list.length > 0 ? `(${list.map(([n, t]) => `${n}: ${t}`).join(', ')})` : ''));
  const fields = fc
    .uniqueArray(fc.tuple(fc.constantFrom('a', 'b', 'c'), args, output), {
      selector: ([n]) => n,
      maxLength: 3,
    })
    .map((list) => list.map(([n, a, t]) => `${n}${a}: ${t}`).join('\n'));
  const inputFields = fc
    .uniqueArray(fc.tuple(fc.constantFrom('a', 'b'), input), { selector: ([n]) => n, maxLength: 2 })
    .map((list) => list.map(([n, t]) => `${n}: ${t}`).join('\n'));
  return fc
    .record({
      query: fields,
      user: fields,
      userIsNode: maybe('implements Node'),
      filter: inputFields,
      colors: fc.subarray(['RED', 'GREEN', 'BLUE'], { minLength: 1 }),
      pets: fc.subarray(['Cat', 'Dog'], { minLength: 1 }),
      extra: maybe('type Extra { id: ID! }'),
      directive: fc.constantFrom(
        '',
        'directive @tag on FIELD',
        'directive @tag(n: Int!) repeatable on FIELD | QUERY',
      ),
    })
    .map(
      (s) => `
        type Query { id: ID! ${s.query} }
        interface Node { id: ID! }
        type User ${s.userIsNode} { id: ID! ${s.user} }
        type Cat implements Node { id: ID! }
        type Dog implements Node { id: ID! }
        union Pet = ${s.pets.join(' | ')}
        input Filter { q: String ${s.filter} }
        enum Color { ${s.colors.join(' ')} }
        scalar Url
        ${s.extra}
        ${s.directive}`,
    );
})();

describe('agreement with the reference implementation', () => {
  // Random schemas differ in many places, and one breaking change hides a wrong verdict on another. So every
  // possible change of a single type is tried as well.
  const wrapped = (names: string[]) =>
    names.flatMap((n) => [n, `${n}!`, `[${n}]`, `[${n}!]`, `[${n}]!`, `[${n}!]!`]);
  const outputs = wrapped(['Int', 'Float', 'String', 'ID', 'Boolean', 'Color', 'Url', 'User', 'Pet', 'Node']);
  const inputs = wrapped(['Int', 'Float', 'String', 'ID', 'Boolean', 'Color', 'Shade', 'Url', 'Filter']);
  it.each<[string, string[], (type: string) => string]>([
    ['result', outputs, (type) => `type T { f: ${type} }`],
    ['argument', inputs, (type) => `type T { f(a: ${type}): ID }`],
    ['input field', inputs, (type) => `input I { a: ${type} }`],
  ])(
    'judges every change of the type of a %s like graphql-js does',
    { timeout: 60_000 },
    async (_name, types, use) => {
      const schema = (type: string) => `
      type Query { id: ID }
      interface Node { id: ID! }
      type User implements Node { id: ID! }
      union Pet = User
      input Filter { q: String }
      enum Color { RED }
      enum Shade { RED DARK }
      scalar Url
      ${use(type)}`;
      const parsed = new Map(types.map((t) => [t, buildSchema(schema(t))]));
      const documents = new Map<string, ApiDocument>();
      for (const t of types) documents.set(t, await parse(schema(t)));
      const wrong: string[] = [];
      for (const before of types) {
        for (const after of types) {
          const expected = findBreakingChanges(parsed.get(before)!, parsed.get(after)!).length > 0;
          const report = compareDocuments(documents.get(before)!, documents.get(after)!, {
            rules: defaultRules,
          });
          const actual = report.summary.compatibility.breaking > 0;
          if (actual !== expected)
            wrong.push(`${before} → ${after}: ${expected ? 'breaking' : 'not breaking'}`);
        }
      }
      expect(wrong).toEqual([]);
    },
  );

  it('finds a breaking change exactly when graphql-js does', async () => {
    let breaking = 0;
    await fc.assert(
      fc.asyncProperty(arbitrarySchema, arbitrarySchema, fc.boolean(), async (a, b, same) => {
        // Unrelated schemas nearly always break, so also compare schemas that differ in one line.
        const lines = a.split('\n');
        const other = b.split('\n');
        const after =
          same && lines.length === other.length
            ? lines.map((l, i) => (i % 3 === 0 ? other[i] : l)).join('\n')
            : b;
        let schemas: [ReturnType<typeof buildSchema>, ReturnType<typeof buildSchema>];
        try {
          schemas = [buildSchema(a), buildSchema(after)];
        } catch {
          return;
        }
        const expected = findBreakingChanges(...schemas);
        const report = await compare(a, after);
        const actual = report.changes.filter((c) => c.compatibility === 'breaking');
        if (expected.length > 0) breaking++;
        expect(
          actual.length > 0,
          `graphql-js: ${expected.map((e) => e.description)} | apicompare: ${actual.map((c) => c.title)}`,
        ).toBe(expected.length > 0);
      }),
      { numRuns: Number(process.env.ORACLE_RUNS ?? 600) },
    );
    expect(breaking).toBeGreaterThan(50);
  });

  it.each<[string, string, string]>([
    ['enum value added', 'type Query { c: C } enum C { A }', 'type Query { c: C } enum C { A B }'],
    [
      'union member added',
      'type Query { u: U } union U = A type A { x: Int } type B { x: Int }',
      'type Query { u: U } union U = A | B type A { x: Int } type B { x: Int }',
    ],
    [
      'interface added',
      'type Query { a: A } type A { x: Int } interface I { x: Int }',
      'type Query { a: A } type A implements I { x: Int } interface I { x: Int }',
    ],
    ['argument default changed', 'type Query { a(x: Int = 1): Int }', 'type Query { a(x: Int = 2): Int }'],
  ])('asks for attention where graphql-js calls a change dangerous: %s', async (_name, before, after) => {
    expect(findDangerousChanges(buildSchema(before), buildSchema(after))).not.toEqual([]);
    const report = await compare(before, after);
    expect(report.changes.some((c) => c.compatibility === 'risky' || c.compatibility === 'behavioural')).toBe(
      true,
    );
    expect(report.summary.compatibility.breaking).toBe(0);
  });
});
