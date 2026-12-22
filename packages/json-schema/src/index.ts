import type { ApiComparePlugin } from '@apicompare/core';
import { jsonSchemaAdapter } from './adapter.js';

export { hasTopLevelKey, jsonSchemaAdapter } from './adapter.js';
export { type ConverterOptions, SchemaConverter } from './converter.js';
export {
  createLocator,
  DocumentSet,
  entries,
  get,
  getString,
  isObject,
  type JsonObject,
  type Position,
  parsePointer,
  parseText,
  pointer,
  type Resolved,
  resolveUri,
  toJsonValue,
} from './document.js';

export const jsonSchemaPlugin: ApiComparePlugin = {
  name: '@apicompare/json-schema',
  adapters: [jsonSchemaAdapter],
};
