import {
  type ApiComparePlugin,
  type ApiDocument,
  type ApiInfo,
  createDocument,
  type FormatAdapter,
  type ParseContext,
  SpecParseError,
  type SpecSource,
  validateDocument,
} from '@apicompare/core';
import { DocumentSet, get, getString, isObject, SchemaConverter } from '@apicompare/json-schema';
import { ReaderContext, withDescription } from './http.js';
import { readSwagger2 } from './v2.js';
import { readOpenApi3 } from './v3.js';

// Only blanks between tokens: `\s*` after a newline would rescan runs of empty lines and turn quadratic.
const MARKER =
  /(?:^|[{,\n])[ \t]*["']?(?:openapi["']?[ \t]*:[ \t]*["']?3\.\d|swagger["']?[ \t]*:[ \t]*["']?2)/;

export const openApiAdapter: FormatAdapter = {
  id: 'openapi',
  name: 'OpenAPI / Swagger',
  extensions: ['.openapi.json', '.openapi.yaml', '.openapi.yml', '.json', '.yaml', '.yml'],
  detect: ({ content }) => (MARKER.test(content) ? 0.95 : 0),
  parse,
};

export const openApiPlugin: ApiComparePlugin = { name: '@apicompare/openapi', adapters: [openApiAdapter] };

async function parse(source: SpecSource, context: ParseContext): Promise<ApiDocument> {
  const documents = await DocumentSet.load(source, context);
  const root = documents.root;
  if (!isObject(root)) throw new SpecParseError('An OpenAPI document must be an object.', [], source.uri);

  const version = String(get(root, 'openapi') ?? get(root, 'swagger') ?? '');
  const isSwagger = get(root, 'swagger') !== undefined;
  if (isSwagger ? !/^2(\.0)?$/.test(version) : !/^3\.[0-2](\.\d+)?/.test(version)) {
    throw new SpecParseError(
      version === ''
        ? 'The document has neither an "openapi" nor a "swagger" field.'
        : `Version "${version}" is not supported. Supported: Swagger 2.0 and OpenAPI 3.0 to 3.2.`,
      [],
      source.uri,
    );
  }

  const converter = new SchemaConverter(documents, {
    refSiblings: !isSwagger && !version.startsWith('3.0'),
    containers: [isSwagger ? '/definitions' : '/components/schemas'],
  });
  const reader = new ReaderContext(documents, converter);
  const contents = isSwagger ? readSwagger2(reader) : readOpenApi3(reader);
  const info = get(root, 'info');
  const document = createDocument({
    format: 'openapi',
    formatVersion: isSwagger ? '2.0' : version,
    info: withDescription<ApiInfo>(
      { title: getString(info, 'title') ?? 'Untitled API', version: String(get(info, 'version') ?? '') },
      info,
    ),
    ...contents,
    types: converter.types,
    diagnostics: [...documents.diagnostics, ...converter.diagnostics, ...reader.diagnostics],
  });
  if (
    get(root, 'paths') === undefined &&
    get(root, 'webhooks') === undefined &&
    document.types.length === 0
  ) {
    document.diagnostics.push({
      severity: 'warning',
      code: 'empty-document',
      message: 'The document describes no paths.',
    });
  }
  document.diagnostics.push(...validateDocument(document));
  return document;
}
