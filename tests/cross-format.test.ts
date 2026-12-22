/** The same edit, expressed in different specification languages, has to get the same verdict. */
import { asyncApiAdapter, asyncApiPlugin } from '@apicompare/asyncapi';
import { type Compatibility, compareDocuments, type FormatAdapter, PluginRegistry } from '@apicompare/core';
import { graphqlAdapter, graphqlPlugin } from '@apicompare/graphql';
import { jsonSchemaAdapter, jsonSchemaPlugin } from '@apicompare/json-schema';
import { openApiAdapter, openApiPlugin } from '@apicompare/openapi';
import { protobufAdapter, protobufPlugin } from '@apicompare/protobuf';
import { defaultRules, rulesPlugin } from '@apicompare/rules';
import { describe, expect, it } from 'vitest';

interface Model {
  field: { type: 'string' | 'integer'; required?: boolean } | undefined;
  colors: string[];
}

const schema = ({ field, colors }: Model) => ({
  type: 'object',
  required: ['id', ...(field?.required ? ['field'] : [])],
  properties: {
    id: { type: 'string' },
    color: { type: 'string', enum: colors },
    ...(field && { field: { type: field.type } }),
  },
});

const FORMATS: [name: string, adapter: FormatAdapter, render: (m: Model) => string][] = [
  [
    'openapi',
    openApiAdapter,
    (m) =>
      JSON.stringify({
        openapi: '3.1.0',
        info: { title: 'x', version: '1' },
        paths: {
          '/item': {
            get: {
              responses: { 200: { description: '', content: { 'application/json': { schema: schema(m) } } } },
            },
          },
        },
      }),
  ],
  [
    'swagger',
    openApiAdapter,
    (m) =>
      JSON.stringify({
        swagger: '2.0',
        info: { title: 'x', version: '1' },
        paths: { '/item': { get: { responses: { 200: { description: '', schema: schema(m) } } } } },
      }),
  ],
  [
    'asyncapi',
    asyncApiAdapter,
    (m) =>
      JSON.stringify({
        asyncapi: '2.6.0',
        info: { title: 'x', version: '1' },
        channels: { item: { subscribe: { message: { payload: schema(m) } } } },
      }),
  ],
  [
    'json-schema',
    {
      ...jsonSchemaAdapter,
      parse: (s, c) => jsonSchemaAdapter.parse(s, { ...c, schemaDirections: ['output'] }),
    },
    (m) => JSON.stringify(schema(m)),
  ],
  [
    'graphql',
    graphqlAdapter,
    ({ field, colors }) => `
      type Query { item: Item }
      enum Color { ${colors.join(' ')} }
      type Item { id: ID! color: Color ${field ? `field: ${field.type === 'string' ? 'String' : 'Int'}${field.required ? '!' : ''}` : ''} }`,
  ],
  [
    'protobuf',
    protobufAdapter,
    ({ field, colors }) => `syntax = "proto3";
      service Items { rpc Get (Empty) returns (Item); }
      message Empty {}
      enum Color { ${colors.map((c, i) => `${c} = ${i};`).join(' ')} }
      message Item { string id = 1; Color color = 2; ${field ? `${field.type === 'string' ? 'string' : 'int32'} field = 3;` : ''} }`,
  ],
];

const base: Model = { field: { type: 'string' }, colors: ['RED', 'GREEN'] };
const EDITS: [name: string, before: Model, after: Model, verdict: Compatibility | 'none'][] = [
  ['nothing changed', base, base, 'none'],
  ['field added to the output', { ...base, field: undefined }, base, 'compatible'],
  ['field removed from the output', base, { ...base, field: undefined }, 'breaking'],
  ['field changed type', base, { ...base, field: { type: 'integer' } }, 'breaking'],
  ['enum value added to the output', base, { ...base, colors: ['RED', 'GREEN', 'BLUE'] }, 'risky'],
];

describe.each(FORMATS)('%s', (_name, adapter, render) => {
  it.each(EDITS)('%s', async (_edit, before, after, verdict) => {
    const parse = (m: Model) => adapter.parse({ content: render(m) }, {});
    const report = compareDocuments(await parse(before), await parse(after), { rules: defaultRules });
    const worst = report.changes[0]?.compatibility ?? 'none';
    expect(worst, report.changes.map((c) => c.title).join('; ')).toBe(verdict);
  });
});

describe('format detection', () => {
  const registry = new PluginRegistry().register(
    rulesPlugin,
    jsonSchemaPlugin,
    openApiPlugin,
    asyncApiPlugin,
    graphqlPlugin,
    protobufPlugin,
  );

  it.each(FORMATS)('recognises %s without a file name', (_name, adapter, render) => {
    expect(registry.detect({ content: render(base) }).id).toBe(adapter.id);
  });

  it('explains what it supports when nothing matches', () => {
    expect(() => registry.detect({ uri: 'notes.txt', content: 'hello' })).toThrow(
      /notes\.txt.*Supported formats/,
    );
  });

  it('refuses duplicate plugins and unknown names', () => {
    expect(() => registry.register(openApiPlugin)).toThrow('already registered');
    expect(() => registry.adapter('soap')).toThrow('Unknown format');
    expect(() => registry.policy('soap')).toThrow('Unknown policy');
  });
});
