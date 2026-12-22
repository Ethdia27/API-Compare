import {
  type ApiComparePlugin,
  type ApiDocument,
  type Attribute,
  collectReferences,
  createDocument,
  createOperation,
  type Diagnostic,
  type EnumType,
  type FormatAdapter,
  type JsonValue,
  type NamedType,
  type ObjectType,
  type Operation,
  type ParseContext,
  type Property,
  type Reserved,
  type ScalarName,
  SpecParseError,
  type SpecSource,
  type TypeNode,
  validateDocument,
} from '@apicompare/core';
import protobuf from 'protobufjs';

const SCALARS: Record<string, ScalarName> = {
  double: 'number',
  float: 'number',
  int32: 'integer',
  uint32: 'integer',
  sint32: 'integer',
  fixed32: 'integer',
  sfixed32: 'integer',
  int64: 'integer',
  uint64: 'integer',
  sint64: 'integer',
  fixed64: 'integer',
  sfixed64: 'integer',
  bool: 'boolean',
  string: 'string',
  bytes: 'bytes',
};

const MAX_IMPORTS = 1000;

/** protobufjs copies this module-level property, which its typings omit, into every object it creates. */
const parserState = protobuf.parse as unknown as { filename: string | null };

/** Files that only define options. Options are read without their definition, so a missing file is harmless. */
const ANNOTATIONS = /^(google\/(api|rpc|longrunning|protobuf)|buf\/validate|validate|protoc-gen-openapiv2)\//;

export const protobufAdapter: FormatAdapter = {
  id: 'protobuf',
  name: 'Protocol Buffers',
  extensions: ['.proto'],
  detect({ content, uri }) {
    if (/(?:^|\n)[ \t]*(?:syntax|edition)[ \t]*=[ \t]*["'](?:proto[23]|\d{4})["']/.test(content)) return 0.95;
    return uri?.endsWith('.proto') &&
      /(?:^|\n)[ \t]*(?:message|service|enum|package)[ \t]+[\w.]+/.test(content)
      ? 0.9
      : 0;
  },
  parse,
};

export const protobufPlugin: ApiComparePlugin = { name: '@apicompare/protobuf', adapters: [protobufAdapter] };

async function parse(source: SpecSource, context: ParseContext): Promise<ApiDocument> {
  const diagnostics: Diagnostic[] = [];
  const root = new protobuf.Root();
  const entryName = source.uri ?? 'entry.proto';
  const entry = parseFile(root, source.content, entryName, source.uri);
  await loadImports(root, entry.imports ?? [], source.uri ?? '', context, diagnostics);

  // Without this step `required` is not derived from the syntax or edition of the file.
  try {
    root._resolveFeaturesRecursive('proto2');
  } catch (error) {
    // The parser accepts any text as a syntax or edition; only this step finds out that there is no such one.
    throw invalid(error as Error, source.uri);
  }

  const reader = new Reader(root, entryName, diagnostics);
  const { operations, types } = reader.read();
  const packageName = entry.package ?? '';
  const document = createDocument({
    format: 'protobuf',
    formatVersion:
      /(?:^|\n)[ \t]*(?:syntax|edition)[ \t]*=[ \t]*["']([^"']+)["']/.exec(source.content)?.[1] ?? 'proto2',
    info: {
      title: packageName || (source.uri?.split('/').at(-1) ?? 'Protobuf API'),
      version: /(?:^|\.)(v\d+\w*)$/.exec(packageName)?.[1] ?? '',
    },
    semantics: { nominalTypes: true, nullableInputIsOptional: false, origin: 'specified' },
    operations,
    types,
    diagnostics,
  });
  document.diagnostics.push(...validateDocument(document));
  return document;
}

function parseFile(
  root: protobuf.Root,
  content: string,
  filename: string,
  uri: string | undefined,
): protobuf.IParserResult {
  parserState.filename = filename;
  try {
    return protobuf.parse(content, root, { keepCase: true, alternateCommentMode: true });
  } catch (error) {
    throw invalid(error as Error, uri);
  } finally {
    parserState.filename = null;
  }
}

function invalid({ message }: Error, uri: string | undefined): SpecParseError {
  const line = /line (\d+)\)?$/.exec(message)?.[1];
  const diagnostic: Diagnostic = { severity: 'error', code: 'syntax', message };
  if (line !== undefined) diagnostic.line = Number(line);
  return new SpecParseError(
    `${uri ?? 'The document'} is not a valid protobuf file: ${message}`,
    [diagnostic],
    uri,
  );
}

async function loadImports(
  root: protobuf.Root,
  imports: string[],
  entryUri: string,
  context: ParseContext,
  diagnostics: Diagnostic[],
): Promise<void> {
  const queue = [...imports];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const path = queue.shift()!;
    if (seen.has(path)) continue;
    seen.add(path);
    if (seen.size > MAX_IMPORTS)
      throw new SpecParseError(`More than ${MAX_IMPORTS} files are imported.`, [], entryUri);
    const bundled = protobuf.common.get(path);
    if (bundled) {
      if (bundled.nested) root.addJSON(bundled.nested);
      continue;
    }
    const loaded = await loadImport(path, entryUri, context);
    if (!loaded) {
      if (ANNOTATIONS.test(path)) continue;
      diagnostics.push({
        severity: 'warning',
        code: 'import-not-found',
        message: `Import "${path}" could not be loaded. Types from it are not compared.`,
      });
      continue;
    }
    const file = parseFile(root, loaded.content, path, loaded.uri ?? path);
    queue.push(...(file.imports ?? []));
  }
}

/** Import paths are relative to an include directory, which is usually some ancestor of the entry file. */
async function loadImport(
  path: string,
  entryUri: string,
  context: ParseContext,
): Promise<SpecSource | undefined> {
  if (!context.loadExternal) return undefined;
  const join = (directory: string): string =>
    directory === '' ? path : `${directory.replace(/\/$/, '')}/${path}`;
  const candidates = (context.importRoots ?? []).map(join);
  const segments = entryUri.split('/').slice(0, -1);
  for (let depth = segments.length; depth >= 0; depth--) {
    const directory = segments.slice(0, depth).join('/');
    candidates.push(directory === '' && entryUri.startsWith('/') ? `/${path}` : join(directory));
  }
  for (const uri of new Set(candidates)) {
    try {
      return await context.loadExternal(uri);
    } catch {
      // Try the next directory.
    }
  }
  return undefined;
}

class Reader {
  private readonly types = new Map<string, NamedType>();
  private readonly operations: Operation[] = [];
  private readonly own: string[] = [];

  constructor(
    private readonly root: protobuf.Root,
    private readonly entry: string,
    private readonly diagnostics: Diagnostic[],
  ) {}

  read(): { operations: Operation[]; types: NamedType[] } {
    this.walk(this.root);
    const reachable = new Set<string>();
    const visit = (names: Iterable<string>): void => {
      for (const name of names) {
        const type = this.types.get(name);
        if (!type || reachable.has(name)) continue;
        reachable.add(name);
        visit(collectReferences(type.type));
      }
    };
    for (const operation of this.operations) {
      for (const c of operation.request?.content ?? []) visit(collectReferences(c.type));
      for (const r of operation.responses) for (const c of r.content) visit(collectReferences(c.type));
    }
    // Messages without an RPC are exchanged by other means, such as a queue, so both sides matter. The other
    // types are exposed by name only: their direction follows from the RPCs.
    const byRpc = new Set(reachable);
    for (const name of this.own) {
      this.types.get(name)!.exposed = byRpc.has(name) ? [] : ['input', 'output'];
    }
    visit(this.own);
    return {
      operations: this.operations,
      types: [...this.types.values()].filter((t) => reachable.has(t.name)),
    };
  }

  private walk(namespace: protobuf.NamespaceBase): void {
    for (const item of namespace.nestedArray) {
      const isOwn = item.filename === this.entry;
      if (item instanceof protobuf.Type) {
        // Map entries and groups are details of the field that declares them.
        this.add(item, this.message(item), isOwn);
        this.walk(item);
      } else if (item instanceof protobuf.Enum) {
        this.add(item, this.enumeration(item), isOwn);
      } else if (item instanceof protobuf.Service) {
        if (isOwn) for (const method of item.methodsArray) this.operations.push(this.rpc(item, method));
        this.walk(item);
      } else if (item instanceof protobuf.Namespace) {
        this.walk(item);
      } else if (item instanceof protobuf.Field && isOwn) {
        this.diagnostics.push({
          severity: 'info',
          code: 'extension-ignored',
          message: `Extension field "${item.name}" is not compared.`,
        });
      }
    }
  }

  private add(item: protobuf.ReflectionObject, type: TypeNode, isOwn: boolean): void {
    const name = fullName(item);
    this.types.set(name, { name, type });
    if (isOwn) this.own.push(name);
  }

  private rpc(service: protobuf.Service, method: protobuf.Method): Operation {
    const group = fullName(service);
    const attributes: Attribute[] = [
      { name: 'client streaming', value: method.requestStream === true },
      { name: 'server streaming', value: method.responseStream === true },
    ];
    for (const option of method.parsedOptions ?? []) {
      for (const [key, value] of Object.entries(option as Record<string, JsonValue>)) {
        if (key === 'idempotency_level') attributes.push({ name: 'idempotency level', value });
        if (key === '(google.api.http)') attributes.push({ name: 'HTTP mapping', value });
      }
    }
    return createOperation({
      id: `${group}/${method.name}`,
      kind: 'rpc',
      label: `${group}/${method.name}`,
      group,
      deprecated: method.options?.deprecated === true || service.options?.deprecated === true,
      request: {
        required: true,
        content: [{ mediaType: '*', type: this.reference(service, method.requestType) }],
      },
      responses: [
        {
          status: 'result',
          outcome: 'success',
          headers: [],
          content: [{ mediaType: '*', type: this.reference(service, method.responseType) }],
        },
      ],
      attributes,
      ...described(method),
    });
  }

  private reference(scope: protobuf.NamespaceBase, name: string): TypeNode {
    const target = scope.lookup(name.replace(/^\./, ''), [protobuf.Type, protobuf.Enum]);
    if (target) return { kind: 'ref', name: fullName(target) };
    // Usually the consequence of a missing import, which has been reported already.
    const placeholder = name.replace(/^\./, '');
    if (!this.types.has(placeholder)) {
      this.types.set(placeholder, {
        name: placeholder,
        type: { kind: 'any', opaque: [{ name: 'unresolved', value: name }] },
      });
    }
    return { kind: 'ref', name: placeholder };
  }

  private message(type: protobuf.Type): ObjectType {
    const node: ObjectType = {
      kind: 'object',
      additional: true, // Unknown fields are preserved or skipped, never rejected.
      properties: type.fieldsArray.map((f) => this.field(type, f)),
      ...described(type),
    };
    if (type.options?.deprecated === true) node.deprecated = true;
    const reserved = readReserved(type.reserved);
    if (reserved) node.reserved = reserved;
    return node;
  }

  private field(owner: protobuf.Type, field: protobuf.Field): Property {
    let type = this.valueType(owner, field.type);
    if (field instanceof protobuf.MapField) {
      type = { kind: 'object', properties: [], additional: type, keys: this.valueType(owner, field.keyType) };
    } else if (field.repeated) {
      type = { kind: 'array', items: type };
    }
    const options = field.options ?? {};
    const notes: Attribute[] = [];
    if (typeof options.json_name === 'string') notes.push({ name: 'json_name', value: options.json_name });
    if (options.proto3_optional === true) notes.push({ name: 'explicit presence', value: true });
    if (typeof options.packed === 'boolean') notes.push({ name: 'packed', value: options.packed });
    if (notes.length > 0) type = { ...type, opaque: notes };
    if (options.default !== undefined) type = { ...type, default: options.default as JsonValue };
    const property: Property = {
      name: field.name,
      tag: field.id,
      type,
      required: field.required,
      ...described(field),
    };
    if (options.deprecated === true) property.deprecated = true;
    const oneof = field.partOf;
    if (oneof && options.proto3_optional !== true) property.group = oneof.name;
    return property;
  }

  private valueType(owner: protobuf.Type, name: string): TypeNode {
    return Object.hasOwn(SCALARS, name)
      ? { kind: 'scalar', scalar: SCALARS[name]!, encoding: name }
      : this.reference(owner, name);
  }

  private enumeration(type: protobuf.Enum): EnumType {
    const node: EnumType = {
      kind: 'enum',
      encoding: 'enum',
      values: Object.entries(type.values).map(([value, number]) => ({
        value,
        number,
        ...(type.valuesOptions?.[value]?.deprecated === true && { deprecated: true }),
      })),
      ...described(type),
    };
    const reserved = readReserved(type.reserved);
    if (reserved) node.reserved = reserved;
    return node;
  }
}

function fullName(item: protobuf.ReflectionObject): string {
  return item.fullName.replace(/^\./, '');
}

function readReserved(reserved: (number[] | string)[] | undefined): Reserved | undefined {
  if (!reserved?.length) return undefined;
  const names = reserved.filter((r): r is string => typeof r === 'string');
  const ranges = reserved
    .filter((r): r is number[] => Array.isArray(r))
    .map(([from = 0, to = from]): [number, number] => [from, to]);
  return { names, ranges };
}

function described(item: protobuf.ReflectionObject): { description?: string } {
  return item.comment ? { description: item.comment } : {};
}
