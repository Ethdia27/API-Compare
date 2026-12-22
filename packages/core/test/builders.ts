import {
  type ApiDocument,
  type CompareOptions,
  type ComparisonReport,
  compareDocuments,
  createDocument,
  createOperation,
  type ObjectType,
  type Operation,
  type Property,
  type TypeNode,
} from '@apicompare/core';
import { defaultRules } from '@apicompare/rules';

export const string: TypeNode = { kind: 'scalar', scalar: 'string' };
export const integer: TypeNode = { kind: 'scalar', scalar: 'integer' };
export const number: TypeNode = { kind: 'scalar', scalar: 'number' };
export const ref = (name: string): TypeNode => ({ kind: 'ref', name });
export const enumOf = (...values: string[]): TypeNode => ({
  kind: 'enum',
  values: values.map((value) => ({ value })),
});

/** `{ 'id!': integer, name: string }`: a trailing `!` marks a required property. */
export function object(shape: Record<string, TypeNode>, rest: Partial<ObjectType> = {}): ObjectType {
  const properties = Object.entries(shape).map(
    ([key, type]): Property => ({
      name: key.replace(/!$/, ''),
      required: key.endsWith('!'),
      type,
    }),
  );
  return { kind: 'object', properties, additional: true, ...rest };
}

export function endpoint(
  label: string,
  init: { input?: TypeNode; output?: TypeNode } & Partial<Operation> = {},
): Operation {
  const { input, output, ...rest } = init;
  const [method = 'GET', path = '/'] = label.split(' ');
  return createOperation({
    id: `${method} ${path.replace(/\{[^}]*\}/g, '{}')}`,
    kind: 'http',
    label,
    group: path,
    method,
    path,
    responses: [
      {
        status: '200',
        outcome: 'success',
        headers: [],
        content: output ? [{ mediaType: 'application/json', type: output }] : [],
      },
    ],
    ...(input && { request: { required: true, content: [{ mediaType: 'application/json', type: input }] } }),
    ...rest,
  });
}

export function api(
  operations: Operation[],
  types: Record<string, TypeNode> = {},
  rest: Partial<ApiDocument> = {},
): ApiDocument {
  return createDocument({
    format: 'openapi',
    formatVersion: '3.1.0',
    info: { title: 'Test', version: '1.0.0' },
    operations,
    types: Object.entries(types).map(([name, type]) => ({ name, type })),
    ...rest,
  });
}

export function compare(
  before: ApiDocument,
  after: ApiDocument,
  options: Partial<CompareOptions> = {},
): ComparisonReport {
  return compareDocuments(before, after, { rules: defaultRules, ...options });
}

/** Compares a type in both roles and returns `rule id` per direction. */
export function verdicts(before: TypeNode, after: TypeNode): { input: string[]; output: string[] } {
  const only = (key: 'input' | 'output') =>
    compare(api([endpoint('POST /x', { [key]: before })]), api([endpoint('POST /x', { [key]: after })]))
      .changes.map((c) => c.ruleId)
      .sort();
  return { input: only('input'), output: only('output') };
}
