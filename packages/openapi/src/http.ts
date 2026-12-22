import type {
  Diagnostic,
  MediaContent,
  Operation,
  Parameter,
  ParameterLocation,
  Response,
  SecurityAlternative,
  TypeNode,
} from '@apicompare/core';
import {
  type DocumentSet,
  entries,
  get,
  getString,
  isObject,
  type Position,
  pointer,
  type Resolved,
  type SchemaConverter,
} from '@apicompare/json-schema';

export const METHODS = [
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace',
  'query',
] as const;

/** Defined by the media type and security keywords; the specification says to ignore them as parameters. */
const RESERVED_HEADERS = new Set(['accept', 'content-type', 'authorization']);
const LOCATIONS = new Set(['path', 'query', 'header', 'cookie']);

/** State shared by the Swagger 2.0 and OpenAPI 3.x readers. */
export class ReaderContext {
  readonly diagnostics: Diagnostic[] = [];
  private readonly operationIds = new Set<string>();

  constructor(
    readonly documents: DocumentSet,
    readonly converter: SchemaConverter,
  ) {}

  child(at: Position, ...segments: (string | number)[]): Position {
    return { uri: at.uri, pointer: pointer(at.pointer, ...segments) };
  }

  /** Follows a reference to a non-schema object. Problems are recorded and yield `undefined`. */
  object(value: unknown, at: Position): Resolved | undefined {
    const resolved = this.documents.dereference(value, at);
    if (!resolved) return undefined;
    if (isObject(resolved.value)) return resolved;
    this.report('error', 'invalid-object', 'Expected an object.', resolved);
    return undefined;
  }

  report(severity: Diagnostic['severity'], code: string, message: string, at: Position): void {
    this.diagnostics.push({ severity, code, message, pointer: source(at) });
  }

  /**
   * Identity of an HTTP operation. Names of path parameters are erased because they are not part of the URL.
   * Specifications that contain two templates of the same shape are invalid but exist, so keep them apart.
   */
  operationId(method: string, path: string, at: Position): string {
    const normalised = `${method} ${path.replace(/\{[^{}]*\}/g, '{}')}`;
    if (!this.operationIds.has(normalised)) {
      this.operationIds.add(normalised);
      return normalised;
    }
    this.report('warning', 'ambiguous-path', `${method} ${path} matches the same URLs as another path.`, at);
    const literal = `${method} ${path}`;
    this.operationIds.add(literal);
    return literal;
  }
}

export function source(at: Position): string {
  return `${at.uri}#${at.pointer}`;
}

export function withDescription<T extends { description?: string }>(target: T, from: unknown): T {
  const description = getString(from, 'description');
  if (description !== undefined) target.description = description;
  return target;
}

/** Fields that all versions of the specification share. */
export function operationMetadata(value: unknown): Partial<Operation> {
  const metadata: Partial<Operation> = {
    deprecated: get(value, 'deprecated') === true,
    tags: list(get(value, 'tags')).filter((t): t is string => typeof t === 'string'),
  };
  const operationId = getString(value, 'operationId');
  if (operationId !== undefined) metadata.operationId = operationId;
  const summary = getString(value, 'summary');
  if (summary !== undefined) metadata.summary = summary;
  const sunset = getString(value, 'x-sunset');
  if (sunset !== undefined) metadata.sunset = sunset;
  return withDescription(metadata, value);
}

/** Merges path-level parameters with operation-level ones, which win when name and location are equal. */
export function collectParameters(
  context: ReaderContext,
  pathItem: Resolved,
  operation: Resolved,
): { value: unknown; at: Position }[] {
  const merged = new Map<string, { value: unknown; at: Position }>();
  for (const owner of [pathItem, operation]) {
    list(get(owner.value, 'parameters')).forEach((item, i) => {
      const resolved = context.object(item, context.child(owner, 'parameters', i));
      if (!resolved) return;
      const key = `${getString(resolved.value, 'in')}:${getString(resolved.value, 'name')}`;
      merged.set(key, { value: resolved.value, at: resolved });
    });
  }
  return [...merged.values()];
}

export function parameterIdentity(
  context: ReaderContext,
  value: unknown,
  at: Position,
): { name: string; in: ParameterLocation } | undefined {
  const name = getString(value, 'name');
  const where = getString(value, 'in');
  if (name === undefined || where === undefined || !LOCATIONS.has(where)) {
    context.report('error', 'invalid-parameter', 'A parameter needs a name and a valid location.', at);
    return undefined;
  }
  if (where === 'header' && RESERVED_HEADERS.has(name.toLowerCase())) return undefined;
  return { name, in: where as ParameterLocation };
}

/** Style only matters for values with structure, except for path styles that add a prefix. */
export function serialization(
  resolved: TypeNode | undefined,
  style: string,
  explode: boolean,
): string | undefined {
  const plain = resolved?.kind === 'scalar' || resolved?.kind === 'enum';
  if (plain && style !== 'matrix' && style !== 'label') return undefined;
  return explode ? `${style}, exploded` : style;
}

export function createResponse(status: string, hasSuccess: boolean, at: Position): Response {
  const outcome = /^2/.test(status)
    ? 'success'
    : /^[45]/.test(status) || (status === 'default' && hasSuccess)
      ? 'error'
      : status === 'default'
        ? 'success'
        : 'other';
  return { status, outcome, content: [], headers: [], source: source(at) };
}

export function readHeaders(
  context: ReaderContext,
  container: Resolved,
  convert: (header: Resolved) => TypeNode,
): Parameter[] {
  const headers: Parameter[] = [];
  for (const [name, value] of entries(get(container.value, 'headers'))) {
    if (name.toLowerCase() === 'content-type') continue;
    const header = context.object(value, context.child(container, 'headers', name));
    if (!header) continue;
    headers.push(
      withDescription<Parameter>(
        {
          name,
          in: 'header',
          required: get(header.value, 'required') === true,
          deprecated: get(header.value, 'deprecated') === true,
          type: convert(header),
          source: source(header),
        },
        header.value,
      ),
    );
  }
  return headers;
}

export function readSecurity(value: unknown): SecurityAlternative[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter(isObject).map((alternative) =>
    Object.entries(alternative).map(([scheme, scopes]) => ({
      scheme,
      scopes: list(scopes).filter((s): s is string => typeof s === 'string'),
    })),
  );
}

export function checkSecuritySchemes(
  context: ReaderContext,
  operations: readonly Operation[],
  known: ReadonlySet<string>,
): void {
  const missing = new Set<string>();
  for (const operation of operations) {
    for (const { scheme } of operation.security.flat()) {
      if (known.has(scheme) || missing.has(scheme)) continue;
      missing.add(scheme);
      context.report('warning', 'unknown-security-scheme', `Security scheme "${scheme}" is not defined.`, {
        uri: '',
        pointer: '',
      });
    }
  }
}

export function media(mediaType: string, type: TypeNode, at: Position): MediaContent {
  return { mediaType, type, source: source(at) };
}

export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
