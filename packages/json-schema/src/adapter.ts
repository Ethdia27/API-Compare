import {
  type ApiDocument,
  createDocument,
  type Direction,
  type FormatAdapter,
  type NamedType,
  type ParseContext,
  SpecParseError,
  type SpecSource,
} from '@apicompare/core';
import { SchemaConverter } from './converter.js';
import { DocumentSet, entries, get, getString, isObject, pointer } from './document.js';

const CONTAINERS = ['/$defs', '/definitions'];
const ROOT_NAME = '(root)';

export const jsonSchemaAdapter: FormatAdapter = {
  id: 'json-schema',
  name: 'JSON Schema',
  extensions: ['.schema.json', '.schema.yaml', '.schema.yml'],
  detect({ content }) {
    if (hasTopLevelKey(content, '(?:openapi|swagger|asyncapi)')) return 0;
    if (/["']?\$schema["']?\s*:\s*["']https?:\/\/json-schema\.org\//.test(content)) return 0.9;
    return hasTopLevelKey(content, '(?:\\$defs|definitions|properties|allOf|oneOf|anyOf)') ? 0.4 : 0;
  },
  parse,
};

/** Looks for a key without parsing. Good enough for detection; the parser validates later. */
export function hasTopLevelKey(content: string, key: string): boolean {
  // Only blanks may follow the delimiter: `\\s*` would rescan every run of empty lines and turn quadratic.
  return new RegExp(`(?:^|[{,\\n])[ \\t]*["']?${key}["']?[ \\t]*:`).test(content);
}

async function parse(source: SpecSource, context: ParseContext): Promise<ApiDocument> {
  const documents = await DocumentSet.load(source, context);
  const root = documents.root;
  if (!isObject(root) && typeof root !== 'boolean') {
    throw new SpecParseError('A JSON Schema must be an object or a boolean.', [], source.uri);
  }
  const dialect = getString(root, '$schema') ?? '';
  const legacy = /draft-0[3-7]/.test(dialect);
  const converter = new SchemaConverter(documents, { refSiblings: !legacy, containers: CONTAINERS });

  const definitions: string[] = [];
  for (const container of ['$defs', 'definitions']) {
    for (const [name, schema] of entries(get(root, container))) {
      const node = converter.define(schema, { uri: '', pointer: pointer('', container, name) });
      if (node.kind === 'ref') definitions.push(node.name);
    }
  }
  const main = converter.define(root, { uri: '', pointer: '' }, ROOT_NAME);
  const directions: Direction[] = context.schemaDirections ?? ['input', 'output'];
  const rootType = converter.types.find((t) => main.kind === 'ref' && t.name === main.name)!.type;
  // A file that only contains definitions is a library: every definition is something consumers may use.
  const isLibrary = rootType.kind === 'any' && !rootType.opaque && definitions.length > 0;
  const types = converter.types.map((t): NamedType => {
    const exposed = t.name === ROOT_NAME || (isLibrary && definitions.includes(t.name));
    return exposed ? { ...t, exposed: directions } : t;
  });

  const description = getString(root, 'description');
  return createDocument({
    format: 'json-schema',
    formatVersion: /draft[-/]?0?([\d-]+)/.exec(dialect)?.[1] ?? '2020-12',
    info: {
      title: getString(root, 'title') ?? source.uri?.split('/').at(-1) ?? 'Schema',
      version: getString(root, 'version') ?? '',
      ...(description !== undefined && { description }),
    },
    types,
    diagnostics: [...documents.diagnostics, ...converter.diagnostics],
  });
}
