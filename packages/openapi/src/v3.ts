import {
  createOperation,
  type MediaContent,
  type Operation,
  type Parameter,
  type RequestBody,
  type Response,
  type SecurityScheme,
  type Server,
} from '@apicompare/core';
import { entries, get, getString, type Position, type Resolved } from '@apicompare/json-schema';
import {
  checkSecuritySchemes,
  collectParameters,
  createResponse,
  list,
  METHODS,
  media,
  operationMetadata,
  parameterIdentity,
  type ReaderContext,
  readHeaders,
  readSecurity,
  serialization,
  source,
  withDescription,
} from './http.js';

const ROOT: Position = { uri: '', pointer: '' };

export interface HttpContents {
  servers: Server[];
  operations: Operation[];
  securitySchemes: SecurityScheme[];
}

export function readOpenApi3(context: ReaderContext): HttpContents {
  const root = context.documents.root;
  const components = get(root, 'components');
  context.converter.define(
    entries(get(components, 'schemas')).map(([name, schema]) => ({
      schema,
      at: context.child(ROOT, 'components', 'schemas', name),
    })),
  );
  const operations: Operation[] = [];
  const defaultSecurity = readSecurity(get(root, 'security')) ?? [];

  for (const [path, value] of entries(get(root, 'paths'))) {
    if (path.startsWith('x-')) continue;
    const item = context.object(value, context.child(ROOT, 'paths', path));
    if (item) readPathItem(context, path, item, defaultSecurity, operations);
  }
  for (const [name, value] of entries(get(root, 'webhooks'))) {
    const item = context.object(value, context.child(ROOT, 'webhooks', name));
    if (item) operations.push(...readEvents(context, item, `webhook ${name}`, `webhook ${name}`));
  }

  const securitySchemes = readSecuritySchemes(context, get(components, 'securitySchemes'));
  checkSecuritySchemes(context, operations, new Set(securitySchemes.map((s) => s.name)));
  return { servers: readServers(root), operations, securitySchemes };
}

function readServers(root: unknown): Server[] {
  return list(get(root, 'servers')).flatMap((server, i) => {
    const url = getString(server, 'url');
    if (url === undefined || url === '/') return [];
    return [withDescription<Server>({ url: url.replace(/\/$/, ''), source: `#/servers/${i}` }, server)];
  });
}

function readPathItem(
  context: ReaderContext,
  path: string,
  item: Resolved,
  defaultSecurity: Operation['security'],
  operations: Operation[],
): void {
  for (const method of METHODS) {
    const raw = get(item.value, method);
    if (raw === undefined) continue;
    const operation = context.object(raw, context.child(item, method));
    if (!operation) continue;
    const verb = method.toUpperCase();
    const id = context.operationId(verb, path, operation);
    const result = createOperation({
      ...operationMetadata(operation.value),
      id,
      kind: 'http',
      label: `${verb} ${path}`,
      group: path,
      method: verb,
      path,
      parameters: collectParameters(context, item, operation).flatMap((p) => readParameter(context, p) ?? []),
      responses: readResponses(context, operation),
      security: readSecurity(get(operation.value, 'security')) ?? defaultSecurity,
      source: source(operation),
    });
    const request = readRequestBody(context, operation);
    if (request) result.request = request;
    operations.push(result);

    for (const [name, value] of entries(get(operation.value, 'callbacks'))) {
      const callback = context.object(value, context.child(operation, 'callbacks', name));
      for (const [expression, target] of entries(callback?.value)) {
        if (expression.startsWith('x-')) continue;
        const callbackItem = context.object(target, context.child(callback!, expression));
        if (!callbackItem) continue;
        const label = `callback ${name} of ${verb} ${path}`;
        operations.push(...readEvents(context, callbackItem, `${id} callback ${name} ${expression}`, label));
      }
    }
  }
}

/**
 * Webhooks and callbacks run in the opposite direction: the provider sends the request and the client has to
 * understand it. The request body therefore becomes an outgoing message.
 */
function readEvents(context: ReaderContext, item: Resolved, id: string, label: string): Operation[] {
  const operations: Operation[] = [];
  for (const method of METHODS) {
    const raw = get(item.value, method);
    const operation = raw === undefined ? undefined : context.object(raw, context.child(item, method));
    if (!operation) continue;
    const verb = method.toUpperCase();
    const body = readRequestBody(context, operation);
    const parameters = collectParameters(context, item, operation).flatMap(
      (p) => readParameter(context, p) ?? [],
    );
    const message: Response = {
      status: 'message',
      outcome: 'success',
      content: body?.content ?? [],
      headers: parameters,
      source: source(operation),
    };
    const accepted = entries(get(operation.value, 'responses')).map(([status]) => status);
    operations.push(
      createOperation({
        ...operationMetadata(operation.value),
        id: `${id} ${verb}`,
        kind: 'webhook',
        label: verb === 'POST' ? label : `${label} (${verb})`,
        group: label,
        method: verb,
        responses: [message],
        attributes: accepted.length > 0 ? [{ name: 'accepted replies', value: accepted.sort() }] : [],
        source: source(operation),
      }),
    );
  }
  return operations;
}

function readParameter(
  context: ReaderContext,
  { value, at }: { value: unknown; at: Position },
): Parameter | undefined {
  const identity = parameterIdentity(context, value, at);
  if (!identity) return undefined;
  const [mediaType, content] = entries(get(value, 'content'))[0] ?? [];
  const type = context.converter.convert(
    mediaType === undefined ? get(value, 'schema') : get(content, 'schema'),
    mediaType === undefined ? context.child(at, 'schema') : context.child(at, 'content', mediaType, 'schema'),
  );
  const parameter: Parameter = {
    ...identity,
    required: identity.in === 'path' || get(value, 'required') === true,
    deprecated: get(value, 'deprecated') === true,
    type,
    source: source(at),
  };
  const defaultStyle = identity.in === 'query' || identity.in === 'cookie' ? 'form' : 'simple';
  const style = getString(value, 'style') ?? defaultStyle;
  const explode = get(value, 'explode');
  const encoded =
    mediaType === undefined
      ? serialization(
          context.converter.resolve(type),
          style,
          typeof explode === 'boolean' ? explode : style === 'form',
        )
      : mediaType;
  if (encoded !== undefined) parameter.serialization = encoded;
  return withDescription(parameter, value);
}

function readRequestBody(context: ReaderContext, operation: Resolved): RequestBody | undefined {
  const raw = get(operation.value, 'requestBody');
  const body = raw === undefined ? undefined : context.object(raw, context.child(operation, 'requestBody'));
  if (!body) return undefined;
  return withDescription<RequestBody>(
    {
      required: get(body.value, 'required') === true,
      content: readContent(context, body),
      source: source(body),
    },
    body.value,
  );
}

function readContent(context: ReaderContext, owner: Resolved): MediaContent[] {
  return entries(get(owner.value, 'content')).flatMap(([mediaType, value]) => {
    const item = context.object(value, context.child(owner, 'content', mediaType));
    if (!item) return [];
    // `itemSchema` describes the elements of a stream (OpenAPI 3.2).
    const keyword =
      get(item.value, 'schema') === undefined && get(item.value, 'itemSchema') ? 'itemSchema' : 'schema';
    const at = context.child(item, keyword);
    return [media(mediaType, context.converter.convert(get(item.value, keyword), at), at)];
  });
}

function readResponses(context: ReaderContext, operation: Resolved): Response[] {
  const all = entries(get(operation.value, 'responses')).filter(([status]) => !status.startsWith('x-'));
  const hasSuccess = all.some(([status]) => /^[23]/.test(status));
  return all.flatMap(([status, value]) => {
    const response = context.object(value, context.child(operation, 'responses', status));
    if (!response) return [];
    const result = createResponse(status, hasSuccess, response);
    result.content = readContent(context, response);
    result.headers = readHeaders(context, response, (header) =>
      context.converter.convert(get(header.value, 'schema'), context.child(header, 'schema')),
    );
    return [withDescription(result, response.value)];
  });
}

function readSecuritySchemes(context: ReaderContext, schemes: unknown): SecurityScheme[] {
  return entries(schemes).flatMap(([name, value]) => {
    const scheme = context.object(value, context.child(ROOT, 'components', 'securitySchemes', name));
    if (!scheme) return [];
    const type = getString(scheme.value, 'type') ?? 'unknown';
    const attributes: SecurityScheme['attributes'] = [];
    const copy = (key: string, label = key, normalise = (v: string) => v): void => {
      const text = getString(scheme.value, key);
      if (text !== undefined) attributes.push({ name: label, value: normalise(text) });
    };
    if (type === 'apiKey') {
      copy('in', 'location');
      copy('name');
    } else if (type === 'http') copy('scheme', 'scheme', (v) => v.toLowerCase());
    else if (type === 'openIdConnect') copy('openIdConnectUrl', 'discovery URL');
    else if (type === 'oauth2') {
      for (const [flow, definition] of entries(get(scheme.value, 'flows'))) {
        if (!flow.startsWith('x-')) attributes.push({ name: `${flow} flow`, value: flowUrls(definition) });
      }
    }
    return [{ name, type, attributes, source: source(scheme) }];
  });
}

export function flowUrls(definition: unknown): { [key: string]: string } {
  const urls: { [key: string]: string } = {};
  for (const key of ['authorizationUrl', 'tokenUrl', 'refreshUrl', 'deviceAuthorizationUrl']) {
    const url = getString(definition, key);
    if (url !== undefined) urls[key] = url;
  }
  return urls;
}
