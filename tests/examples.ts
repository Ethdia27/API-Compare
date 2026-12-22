import { readFileSync } from 'node:fs';
import type { SpecBundle } from '@apicompare/sdk';

const read = (file: string): string => readFileSync(new URL(`../examples/${file}`, import.meta.url), 'utf8');
const single = (file: string): SpecBundle => ({ uri: file, content: read(file), files: {} });
const payments = (version: string): SpecBundle => ({
  uri: 'payments/payments.proto',
  content: read(`protobuf/${version}/payments/payments.proto`),
  files: { 'payments/money.proto': read(`protobuf/${version}/payments/money.proto`) },
});

/** Every pair of versions below `examples/`. */
export const EXAMPLES: { name: string; old: SpecBundle; new: SpecBundle; passes: boolean }[] = [
  ['openapi-breaking', 'openapi/orders-v1.yaml', 'openapi/orders-v2-breaking.yaml', false] as const,
  ['openapi-compatible', 'openapi/orders-v1.yaml', 'openapi/orders-v1.5-compatible.yaml', true] as const,
  ['swagger2', 'swagger2/inventory-v1.json', 'swagger2/inventory-v2-breaking.json', false] as const,
  ['graphql', 'graphql/catalog-v1.graphql', 'graphql/catalog-v2-breaking.graphql', false] as const,
  ['asyncapi', 'asyncapi/order-events-v1.yaml', 'asyncapi/order-events-v2-breaking.yaml', false] as const,
  ['json-schema', 'json-schema/invoice-v1.json', 'json-schema/invoice-v2-breaking.json', false] as const,
]
  .map(([name, before, after, passes]) => ({ name, old: single(before), new: single(after), passes }))
  .concat({ name: 'protobuf', old: payments('v1'), new: payments('v2'), passes: false });
