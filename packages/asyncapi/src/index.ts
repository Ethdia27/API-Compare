import {
  type ApiComparePlugin,
  type ApiDocument,
  type ApiInfo,
  type Attribute,
  createDocument,
  createOperation,
  type FormatAdapter,
  type MediaContent,
  type NamedType,
  type Operation,
  type Parameter,
  type ParseContext,
  type SecurityAlternative,
  type SecurityScheme,
  type Server,
  SpecParseError,
  type SpecSource,
  type TypeNode,
  validateDocument,
} from '@apicompare/core';
import {
  DocumentSet,
  entries,
  get,
  getString,
  isObject,
  type JsonObject,
  type Position,
  pointer,
  type Resolved,
  SchemaConverter,
  toJsonValue,
} from '@apicompare/json-schema';

const MARKER = /(?:^|[{,\n])[ \t]*["']?asyncapi["']?[ \t]*:[ \t]*["']?[23]\.\d/;

export const asyncApiAdapter: FormatAdapter = {
  id: 'asyncapi',
  name: 'AsyncAPI',
  extensions: ['.asyncapi.yaml', '.asyncapi.yml', '.asyncapi.json'],
  detect: ({ content }) => (MARKER.test(content) ? 0.95 : 0),
  parse,
};

export const asyncApiPlugin: ApiComparePlugin = { name: '@apicompare/asyncapi', adapters: [asyncApiAdapter] };

async function parse(source: SpecSource, context: ParseContext): Promise<ApiDocument> {
  const documents = await DocumentSet.load(source, context);
  const root = documents.root;
  if (!isObject(root)) throw new SpecParseError('An AsyncAPI document must be an object.', [], source.uri);
  const version = String(get(root, 'asyncapi') ?? '');
  if (!/^(2\.\d+|3\.\d+)(\.\d+)?$/.test(version)) {
    throw new SpecParseError(
      `AsyncAPI version "${version}" is not supported. Supported: 2.x and 3.x.`,
      [],
      source.uri,
    );
  }
  const converter = new SchemaConverter(documents, {
    refSiblings: false,
    containers: ['/components/schemas'],
  });
  converter.define(
    entries(get(get(root, 'components'), 'schemas')).map(([name, schema]) => ({
      schema,
      at: { uri: '', pointer: pointer('/components/schemas', name) },
    })),
  );
  const reader = new Reader(documents, converter);
  const contents = version.startsWith('2.') ? reader.readV2() : reader.readV3();
  const info = get(root, 'info');
  const apiInfo: ApiInfo = {
    title: getString(info, 'title') ?? 'Untitled API',
    version: String(get(info, 'version') ?? ''),
  };
  const description = getString(info, 'description');
  if (description !== undefined) apiInfo.description = description;
  const document = createDocument({
    format: 'asyncapi',
    formatVersion: version,
    info: apiInfo,
    servers: contents.servers,
    operations: contents.operations,
    securitySchemes: contents.securitySchemes,
    types: [...converter.types, ...contents.types],
    diagnostics: [...documents.diagnostics, ...converter.diagnostics, ...reader.diagnostics],
  });
  document.diagnostics.push(...validateDocument(document));
  return document;
}

interface Contents {
  servers: Server[];
  operations: Operation[];
  securitySchemes: SecurityScheme[];
  types: NamedType[];
}

interface Message {
  name: string;
  contentType: string;
  type: TypeNode;
}

/**
 * Operations are named from the application's point of view, as AsyncAPI 3 does: `send` means that clients
 * receive the message. AsyncAPI 2 uses the opposite perspective, where clients `subscribe` to what is sent.
 */
class Reader {
  readonly diagnostics: ApiDocument['diagnostics'] = [];
  private readonly root: unknown;
  private readonly ids = new Set<string>();

  constructor(
    private readonly documents: DocumentSet,
    private readonly converter: SchemaConverter,
  ) {
    this.root = documents.root;
  }

  readV2(): Contents {
    const operations: Operation[] = [];
    const serverSecurity = this.serverSecurity();
    for (const [address, value] of entries(get(this.root, 'channels'))) {
      const channel = this.object(value, { uri: '', pointer: pointer('/channels', address) });
      if (!channel) continue;
      for (const [keyword, action] of [
        ['publish', 'receive'],
        ['subscribe', 'send'],
      ] as const) {
        const raw = get(channel.value, keyword);
        const operation = raw === undefined ? undefined : this.object(raw, child(channel, keyword));
        if (!operation) continue;
        const merged = this.applyTraits(operation);
        const message = this.object(get(merged.value, 'message') ?? {}, child(merged, 'message'));
        const alternatives = get(message?.value, 'oneOf');
        const messages = Array.isArray(alternatives)
          ? alternatives.flatMap((m, i) => this.message(m, child(message!, 'oneOf', i)) ?? [])
          : [this.message(get(merged.value, 'message') ?? {}, child(merged, 'message'))].filter(
              (m) => m !== undefined,
            );
        const operationId = getString(merged.value, 'operationId');
        operations.push(
          this.operation(action, address, channel, merged, messages, undefined, operationId, serverSecurity),
        );
      }
    }
    return { operations, servers: this.servers(), securitySchemes: this.securitySchemes(), types: [] };
  }

  readV3(): Contents {
    const operations: Operation[] = [];
    const serverSecurity = this.serverSecurity();
    const used = new Set<string>();
    for (const [name, value] of entries(get(this.root, 'operations'))) {
      const raw = this.object(value, { uri: '', pointer: pointer('/operations', name) });
      if (!raw) continue;
      const operation = this.applyTraits(raw);
      const action = getString(operation.value, 'action');
      const channel = this.object(get(operation.value, 'channel'), child(operation, 'channel'));
      if (!channel || (action !== 'send' && action !== 'receive')) {
        this.report('invalid-operation', `Operation "${name}" needs an action and a channel.`, operation);
        continue;
      }
      used.add(channel.pointer);
      const reply = get(operation.value, 'reply');
      const replyAt = child(operation, 'reply');
      const resolvedReply = reply === undefined ? undefined : this.object(reply, replyAt);
      const replyChannel = get(resolvedReply?.value, 'channel');
      const replyMessages =
        resolvedReply &&
        this.selectMessages(
          resolvedReply,
          replyChannel === undefined ? undefined : this.object(replyChannel, child(resolvedReply, 'channel')),
        );
      const address = getString(channel.value, 'address') ?? parseName(channel.pointer);
      operations.push(
        this.operation(
          action,
          address,
          channel,
          operation,
          this.selectMessages(operation, channel),
          replyMessages,
          name,
          serverSecurity,
        ),
      );
    }

    // Channels may be described without saying who sends. Their messages then matter to both sides.
    const types: NamedType[] = [];
    for (const [name, value] of entries(get(this.root, 'channels'))) {
      const channel = this.object(value, { uri: '', pointer: pointer('/channels', name) });
      if (!channel || used.has(channel.pointer)) continue;
      for (const message of this.selectMessages(undefined, channel)) {
        types.push({ name: `${name}/${message.name}`, type: message.type, exposed: ['input', 'output'] });
      }
    }
    return { operations, servers: this.servers(), securitySchemes: this.securitySchemes(), types };
  }

  private operation(
    action: 'send' | 'receive',
    address: string,
    channel: Resolved,
    operation: Resolved,
    messages: Message[],
    reply: Message[] | undefined,
    operationId: string | undefined,
    serverSecurity: SecurityAlternative[],
  ): Operation {
    const base = `${action} ${address.replace(/\{[^{}]*\}/g, '{}')}`;
    const id = this.ids.has(base) ? `${base} (${operationId ?? this.ids.size})` : base;
    this.ids.add(id);
    const attributes: Attribute[] = [];
    for (const [owner, label] of [
      [channel, 'channel bindings'],
      [operation, 'operation bindings'],
    ] as const) {
      const bindings = get(owner.value, 'bindings');
      const resolved = bindings === undefined ? undefined : this.object(bindings, child(owner, 'bindings'));
      if (resolved) attributes.push({ name: label, value: toJsonValue(resolved.value) });
    }
    const security = this.readSecurity(get(operation.value, 'security'));
    const result = createOperation({
      id,
      kind: action,
      label: `${action} ${address}`,
      group: address,
      path: address,
      deprecated: get(operation.value, 'deprecated') === true,
      parameters: this.channelParameters(channel),
      security: security ?? serverSecurity,
      attributes,
      source: position(operation),
    });
    if (operationId !== undefined) result.operationId = operationId;
    const summary = getString(operation.value, 'summary');
    if (summary !== undefined) result.summary = summary;
    const description = getString(operation.value, 'description');
    if (description !== undefined) result.description = description;

    const outgoing = action === 'send' ? messages : (reply ?? []);
    const incoming = action === 'send' ? (reply ?? []) : messages;
    if (outgoing.length > 0) {
      const status = action === 'send' ? 'message' : 'reply';
      result.responses = [{ status, outcome: 'success', headers: [], content: toContent(outgoing) }];
    }
    if (incoming.length > 0) result.request = { required: true, content: toContent(incoming) };
    return result;
  }

  /** Messages an operation is limited to, or else all messages of its channel. */
  private selectMessages(operation: Resolved | undefined, channel: Resolved | undefined): Message[] {
    const listed = get(operation?.value, 'messages');
    if (operation && Array.isArray(listed)) {
      return listed.flatMap((m, i) => {
        const name = getString(m, '$ref')?.split('/').at(-1);
        return this.message(m, child(operation, 'messages', i), name) ?? [];
      });
    }
    if (!channel) return [];
    return entries(get(channel.value, 'messages')).flatMap(
      ([name, m]) => this.message(m, child(channel, 'messages', name), name) ?? [],
    );
  }

  private message(value: unknown, at: Position, key?: string): Message | undefined {
    const reference = getString(value, '$ref')?.split('/').at(-1);
    const resolved = this.object(value, at);
    if (!resolved) return undefined;
    const message = this.applyTraits(resolved);
    const name =
      key ?? getString(message.value, 'name') ?? reference ?? getString(message.value, 'title') ?? 'message';
    const contentType =
      getString(message.value, 'contentType') ??
      getString(this.root, 'defaultContentType') ??
      'application/json';
    const type: TypeNode = {
      kind: 'object',
      title: name,
      additional: true,
      properties: [
        {
          name: 'payload',
          required: true,
          type: this.payload(message),
          source: position(child(message, 'payload')),
        },
      ],
      source: position(message),
    };
    const headers = get(message.value, 'headers');
    if (headers !== undefined) {
      const node = this.converter.convert(headers, child(message, 'headers'));
      const structure = this.converter.resolve(node);
      type.properties.push({
        name: 'headers',
        required: structure?.kind === 'object' && structure.properties.some((p) => p.required),
        type: node,
        source: position(child(message, 'headers')),
      });
    }
    const correlation = get(message.value, 'correlationId');
    const correlationId =
      correlation === undefined ? undefined : this.object(correlation, child(message, 'correlationId'));
    const location = getString(correlationId?.value, 'location');
    if (location !== undefined) type.opaque = [{ name: 'correlationId', value: location }];
    return { name, contentType, type };
  }

  private payload(message: Resolved): TypeNode {
    const at = child(message, 'payload');
    let schema = get(message.value, 'payload');
    let format = getString(message.value, 'schemaFormat');
    let schemaAt: Position = at;
    // AsyncAPI 3 can wrap the schema together with its format.
    if (isObject(schema) && getString(schema, 'schemaFormat') !== undefined && schema.schema !== undefined) {
      format = getString(schema, 'schemaFormat');
      schema = schema.schema;
      schemaAt = child(at, 'schema');
    }
    if (format !== undefined && !/asyncapi|schema\+json|schema\+yaml|json-schema/i.test(format)) {
      this.report(
        'unsupported-schema-format',
        `Payload format "${format}" is compared as a whole, not by field.`,
        at,
        'info',
      );
      const target = this.documents.dereference(schema, schemaAt);
      return { kind: 'any', opaque: [{ name: format, value: toJsonValue(target?.value ?? schema) }] };
    }
    return this.converter.convert(schema, schemaAt);
  }

  private channelParameters(channel: Resolved): Parameter[] {
    return entries(get(channel.value, 'parameters')).flatMap(([name, value]): Parameter[] => {
      const parameter = this.object(value, child(channel, 'parameters', name));
      if (!parameter) return [];
      const schema = get(parameter.value, 'schema');
      const values = get(parameter.value, 'enum');
      let type: TypeNode = { kind: 'scalar', scalar: 'string' };
      if (schema !== undefined) type = this.converter.convert(schema, child(parameter, 'schema'));
      else if (Array.isArray(values))
        type = this.converter.convert({ type: 'string', enum: values }, parameter);
      return [{ name, in: 'path', required: true, deprecated: false, type, source: position(parameter) }];
    });
  }

  private servers(): Server[] {
    return entries(get(this.root, 'servers')).flatMap(([name, value]) => {
      const server = this.object(value, { uri: '', pointer: pointer('/servers', name) });
      if (!server) return [];
      const protocol = getString(server.value, 'protocol') ?? '';
      const address =
        getString(server.value, 'url') ??
        `${getString(server.value, 'host') ?? name}${getString(server.value, 'pathname') ?? ''}`;
      return [
        { url: address.includes('://') ? address : `${protocol}://${address}`, source: position(server) },
      ];
    });
  }

  private serverSecurity(): SecurityAlternative[] {
    const found = new Map<string, SecurityAlternative>();
    for (const [name, value] of entries(get(this.root, 'servers'))) {
      const server = this.object(value, { uri: '', pointer: pointer('/servers', name) });
      for (const alternative of this.readSecurity(get(server?.value, 'security')) ?? []) {
        found.set(JSON.stringify(alternative), alternative);
      }
    }
    return [...found.values()];
  }

  /** Version 2 lists requirement objects; version 3 lists schemes or references to them. */
  private readSecurity(value: unknown): SecurityAlternative[] | undefined {
    if (!Array.isArray(value)) return undefined;
    return value.filter(isObject).map((item) => {
      const reference = getString(item, '$ref');
      if (reference !== undefined)
        return [{ scheme: reference.split('/').at(-1)!, scopes: strings(item.scopes) }];
      if (getString(item, 'type') !== undefined)
        return [{ scheme: String(item.type), scopes: strings(item.scopes) }];
      return Object.entries(item).map(([scheme, scopes]) => ({ scheme, scopes: strings(scopes) }));
    });
  }

  private securitySchemes(): SecurityScheme[] {
    const container = '/components/securitySchemes';
    return entries(get(get(this.root, 'components'), 'securitySchemes')).flatMap(([name, value]) => {
      const scheme = this.object(value, { uri: '', pointer: pointer(container, name) });
      if (!scheme) return [];
      const attributes = ['in', 'name', 'scheme', 'openIdConnectUrl'].flatMap((key): Attribute[] => {
        const text = getString(scheme.value, key);
        return text === undefined ? [] : [{ name: key, value: text }];
      });
      return [
        { name, type: getString(scheme.value, 'type') ?? 'unknown', attributes, source: position(scheme) },
      ];
    });
  }

  /** Traits provide defaults: whatever the operation or message says itself wins. */
  private applyTraits(target: Resolved): Resolved {
    const traits = get(target.value, 'traits');
    if (!Array.isArray(traits)) return target;
    let merged: JsonObject = {};
    traits.forEach((trait, i) => {
      const resolved = this.object(trait, child(target, 'traits', i));
      if (resolved) merged = mergePatch(merged, resolved.value as JsonObject);
    });
    return { ...target, value: mergePatch(merged, target.value as JsonObject) };
  }

  private object(value: unknown, at: Position): Resolved | undefined {
    const resolved = this.documents.dereference(value, at);
    if (!resolved) return undefined;
    if (isObject(resolved.value)) return resolved;
    this.report('invalid-object', 'Expected an object.', at);
    return undefined;
  }

  private report(code: string, message: string, at: Position, severity: 'error' | 'info' = 'error'): void {
    this.diagnostics.push({ severity, code, message, pointer: position(at) });
  }
}

function toContent(messages: Message[]): MediaContent[] {
  const byType = new Map<string, Message[]>();
  for (const message of messages) {
    byType.set(message.contentType, [...(byType.get(message.contentType) ?? []), message]);
  }
  return [...byType].map(([mediaType, group]) => ({
    mediaType,
    type:
      group.length === 1
        ? group[0]!.type
        : { kind: 'union', mode: 'one', variants: group.map((m) => m.type) },
  }));
}

function mergePatch(base: JsonObject, patch: JsonObject): JsonObject {
  const result: JsonObject = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const previous = get(result, key);
    result[key] = isObject(previous) && isObject(value) ? mergePatch(previous, value) : value;
  }
  return result;
}

function child(at: Position, ...segments: (string | number)[]): Position {
  return { uri: at.uri, pointer: pointer(at.pointer, ...segments) };
}

function position(at: Position): string {
  return `${at.uri}#${at.pointer}`;
}

function parseName(target: string): string {
  return target.split('/').at(-1)!.replaceAll('~1', '/').replaceAll('~0', '~');
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}
