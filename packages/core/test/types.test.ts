import type { TypeNode } from '@apicompare/core';
import { describe, expect, it } from 'vitest';
import {
  api,
  compare,
  endpoint,
  enumOf,
  integer,
  number,
  object,
  ref,
  string,
  verdicts,
} from './builders.js';

const nullable = (node: TypeNode): TypeNode => ({ ...node, nullable: true });
const union = (...variants: TypeNode[]): TypeNode => ({ kind: 'union', mode: 'any', variants });

describe('type comparison depends on the direction of data flow', () => {
  it.each<[string, TypeNode, TypeNode, string[], string[]]>([
    ['identical', string, string, [], []],
    ['integer to number', integer, number, ['request-type-widened'], ['response-type-widened']],
    ['number to integer', number, integer, ['request-type-narrowed'], ['response-type-narrowed']],
    ['string to integer', string, integer, ['type-incompatible'], ['type-incompatible']],
    ['anything to string', { kind: 'any' }, string, ['request-type-narrowed'], ['response-type-narrowed']],
    ['string to anything', string, { kind: 'any' }, ['request-type-widened'], ['response-type-widened']],
    ['became nullable', string, nullable(string), ['request-null-accepted'], ['response-became-nullable']],
    ['no longer nullable', nullable(string), string, ['request-null-rejected'], ['response-never-null']],
    [
      'enum value added',
      enumOf('a'),
      enumOf('a', 'b'),
      ['request-enum-value-added'],
      ['response-enum-value-added'],
    ],
    [
      'enum value removed',
      enumOf('a', 'b'),
      enumOf('a'),
      ['request-enum-value-removed'],
      ['response-enum-value-removed'],
    ],
    ['string to enum', string, enumOf('a'), ['request-type-narrowed'], ['response-type-narrowed']],
    ['enum to string', enumOf('a'), string, ['request-type-widened'], ['response-type-widened']],
    [
      'string to numeric enum',
      string,
      { kind: 'enum', values: [{ value: 1 }] },
      ['type-incompatible'],
      ['type-incompatible'],
    ],
    [
      'optional field added',
      object({}),
      object({ a: string }),
      ['request-optional-field-added'],
      ['response-field-added'],
    ],
    [
      'required field added',
      object({}),
      object({ 'a!': string }),
      ['request-required-field-added'],
      ['response-field-added'],
    ],
    [
      'optional field removed',
      object({ a: string }),
      object({}),
      ['request-field-removed'],
      ['response-optional-field-removed'],
    ],
    [
      'required field removed',
      object({ 'a!': string }),
      object({}),
      ['request-field-removed'],
      ['response-required-field-removed'],
    ],
    [
      'field became required',
      object({ a: string }),
      object({ 'a!': string }),
      ['request-field-became-required'],
      ['response-field-became-required'],
    ],
    [
      'field became optional',
      object({ 'a!': string }),
      object({ a: string }),
      ['request-field-became-optional'],
      ['response-field-became-optional'],
    ],
    [
      'object to array',
      object({}),
      { kind: 'array', items: object({}) },
      ['type-incompatible'],
      ['type-incompatible'],
    ],
    ['alternative added', string, union(string, integer), ['variant-added'], ['response-variant-added']],
    ['alternative removed', union(string, integer), string, ['request-variant-removed'], ['variant-removed']],
    ['order of alternatives', union(string, integer), union(integer, string), [], []],
  ])('%s', (_name, before, after, input, output) => {
    expect(verdicts(before, after)).toEqual({ input, output });
  });

  it('treats removal from a closed request as rejection', () => {
    const before = object({ a: string }, { additional: false });
    expect(verdicts(before, object({}, { additional: false })).input).toEqual(['request-field-rejected']);
  });

  it('orders constraints by what they admit', () => {
    const between = (min: number, max: number): TypeNode => ({
      kind: 'scalar',
      scalar: 'integer',
      minimum: { value: min, exclusive: false },
      maximum: { value: max, exclusive: false },
    });
    expect(verdicts(between(0, 10), between(0, 5))).toEqual({
      input: ['request-constraint-tightened'],
      output: ['response-constraint-tightened'],
    });
    expect(verdicts(between(0, 10), between(0, 20))).toEqual({
      input: ['request-constraint-relaxed'],
      output: ['response-constraint-relaxed'],
    });
  });

  it('asks for a review when a pattern is edited, because inclusion is undecidable in practice', () => {
    const pattern = (p: string): TypeNode => ({ kind: 'scalar', scalar: 'string', pattern: p });
    expect(verdicts(pattern('^a'), pattern('^b'))).toEqual({
      input: ['constraint-changed'],
      output: ['constraint-changed'],
    });
  });

  it('does not lose changes to keywords it cannot interpret', () => {
    const withNot = (value: string): TypeNode => ({
      ...string,
      opaque: [{ name: 'not', value: { const: value } }],
    });
    expect(verdicts(withNot('a'), withNot('b')).input).toEqual(['unsupported-constraint-changed']);
  });

  it('judges alternatives with the same label one by one', () => {
    const short: TypeNode = { kind: 'scalar', scalar: 'string', maxLength: 1 };
    expect(verdicts(nullable(short), union(short, string)).output).toContain('response-variant-added');
  });

  it('recognises an alternative that another one already covers', () => {
    expect(verdicts(union(integer, number, string), union(number, string)).input).toEqual([
      'variant-removed',
    ]);
  });
});

describe('shared types', () => {
  const operations = [
    endpoint('GET /a', { output: ref('User') }),
    endpoint('GET /b', { output: object({ list: { kind: 'array', items: ref('Wrapper') } }) }),
    endpoint('POST /c', { input: ref('User') }),
    endpoint('GET /unrelated', { output: string }),
  ];
  const types = (user: TypeNode) => ({ User: user, Wrapper: object({ 'user!': ref('User') }) });

  it('reports one change and attributes it to every operation, including indirect users', () => {
    const report = compare(
      api(operations, types(object({ 'email!': string }))),
      api(operations, types(object({}))),
    );
    expect(report.changes).toHaveLength(1);
    const [change] = report.changes;
    expect(change).toMatchObject({
      path: 'User › email',
      compatibility: 'breaking',
      ruleId: 'response-required-field-removed',
      directions: ['input', 'output'],
      affectedOperations: [
        { label: 'GET /a', usages: ['response 200'] },
        { label: 'GET /b', usages: ['response 200'] },
        { label: 'POST /c', usages: ['request'] },
      ],
    });
    expect(change!.assessments.map((a) => [a.direction, a.ruleId])).toEqual([
      ['output', 'response-required-field-removed'],
      ['input', 'request-field-removed'],
    ]);
  });

  it('terminates on recursive types and reports nested changes once', () => {
    const tree = (value: TypeNode) => ({
      Node: object({ 'value!': value, children: { kind: 'array', items: ref('Node') } }),
    });
    const report = compare(
      api([endpoint('GET /tree', { output: ref('Node') })], tree(string)),
      api([endpoint('GET /tree', { output: ref('Node') })], tree(integer)),
    );
    expect(report.changes.map((c) => c.path)).toEqual(['Node › value']);
  });

  it('does not treat a renamed schema as breaking when names are not transmitted', () => {
    const report = compare(
      api([endpoint('GET /a', { output: ref('User') })], { User: object({ 'id!': string }) }),
      api([endpoint('GET /a', { output: ref('Account') })], { Account: object({ 'id!': string }) }),
    );
    expect(report.changes.map((c) => c.ruleId)).toEqual(['schema-renamed']);
    expect(report.passed).toBe(true);
  });

  it('still compares the content of a renamed schema', () => {
    const report = compare(
      api([endpoint('GET /a', { output: ref('User') })], { User: object({ 'id!': string }) }),
      api([endpoint('GET /a', { output: ref('Account') })], { Account: object({ 'id!': integer }) }),
    );
    expect(report.changes.map((c) => [c.ruleId, c.path])).toEqual([
      ['type-incompatible', 'Account › id'],
      ['schema-renamed', 'User'],
    ]);
  });

  it('sees through extraction of an inline schema', () => {
    const report = compare(
      api([endpoint('GET /a', { output: object({ 'id!': string }) })]),
      api([endpoint('GET /a', { output: ref('User') })], { User: object({ 'id!': string }) }),
    );
    expect(report.changes.map((c) => c.ruleId)).toEqual(['type-added']);
  });

  it('mentions unused schemas without judging them', () => {
    const report = compare(api([], { Unused: object({ 'a!': string }) }), api([], { Unused: object({}) }));
    expect(report.changes.map((c) => [c.ruleId, c.compatibility])).toEqual([
      ['unreferenced-schema-changed', 'compatible'],
    ]);
  });

  it('hides read-only fields from requests and write-only fields from responses', () => {
    const withAccess = (access: 'read' | 'write') => {
      const node = object({ 'x!': string });
      node.properties[0]!.access = access;
      return node;
    };
    expect(verdicts(object({}), withAccess('read')).input).toEqual([]);
    expect(verdicts(object({}), withAccess('write')).output).toEqual([]);
    expect(verdicts(object({ 'x!': string }), withAccess('read')).input).toEqual([
      'request-field-became-read-only',
    ]);
  });
});
