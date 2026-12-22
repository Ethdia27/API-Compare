import {
  createOperation,
  type ObjectType,
  type Operation,
  type Parameter,
  type Property,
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
import { flowUrls, type HttpContents } from './v3.js';

const ROOT: Position = { uri: '', pointer: '' };
const FORM_TYPES = ['multipart/form-data', 'application/x-www-form-urlencoded'];

/** `collectionFormat` expressed in OpenAPI 3 terms, so that a migration between versions compares as equal. */
const STYLES: Record<string, (location: string) => [style: string, explode: boolean]> = {
  csv: (location) => [location === 'query' ? 'form' : 'simple', false],
  multi: () => ['form', true],
  ssv: () => ['spaceDelimited', false],
  pipes: () => ['pipeDelimited', false],
  tsv: () => ['tabDelimited', false],
};

const FLOW_NAMES: Record<string, string> = {
  accessCode: 'authorizationCode',
  application: 'clientCredentials',
};

export function readSwagger2(context: ReaderContext): HttpContents {
  const root = context.documents.root;
  context.converter.define(
    entries(get(root, 'definitions')).map(([name, schema]) => ({
      schema,
      at: context.child(ROOT, 'definitions', name),
    })),
  );
  const defaultSecurity = readSecurity(get(root, 'security')) ?? [];
  const operations: Operation[] = [];
  for (const [path, value] of entries(get(root, 'paths'))) {
    if (path.startsWith('x-')) continue;
    const item = context.object(value, context.child(ROOT, 'paths', path));
    if (!item) continue;
    for (const method of METHODS) {
      const raw = get(item.value, method);
      const operation = raw === undefined ? undefined : context.object(raw, context.child(item, method));
      if (operation) operations.push(readOperation(context, path, method, item, operation, defaultSecurity));
    }
  }
  const securitySchemes = readSecuritySchemes(context, get(root, 'securityDefinitions'));
  checkSecuritySchemes(context, operations, new Set(securitySchemes.map((s) => s.name)));
  return { servers: readServers(root), operations, securitySchemes };
}

function readServers(root: unknown): Server[] {
  const host = getString(root, 'host');
  const basePath = (getString(root, 'basePath') ?? '').replace(/\/$/, '');
  if (host === undefined) return basePath ? [{ url: basePath, source: '#/basePath' }] : [];
  const schemes = strings(get(root, 'schemes'));
  return (schemes.length > 0 ? schemes : ['https']).map((scheme) => ({
    url: `${scheme}://${host}${basePath}`,
    source: '#/host',
  }));
}

function readOperation(
  context: ReaderContext,
  path: string,
  method: string,
  item: Resolved,
  operation: Resolved,
  defaultSecurity: Operation['security'],
): Operation {
  const root = context.documents.root;
  const verb = method.toUpperCase();
  const mediaTypes = (key: string): string[] => {
    const own = get(operation.value, key);
    const types = strings(own === undefined ? get(root, key) : own);
    return types.length > 0 ? types : ['application/json'];
  };
  const parameters: Parameter[] = [];
  const formFields: { value: unknown; at: Position }[] = [];
  let request: RequestBody | undefined;
  for (const { value, at } of collectParameters(context, item, operation)) {
    const where = getString(value, 'in');
    if (where === 'body') {
      const schemaAt = context.child(at, 'schema');
      const type = context.converter.convert(get(value, 'schema'), schemaAt);
      request = withDescription<RequestBody>(
        {
          required: get(value, 'required') === true,
          content: mediaTypes('consumes').map((m) => media(m, type, schemaAt)),
          source: source(at),
        },
        value,
      );
    } else if (where === 'formData') {
      formFields.push({ value, at });
    } else {
      const parameter = readParameter(context, value, at);
      if (parameter) parameters.push(parameter);
    }
  }
  if (formFields.length > 0) request = readForm(context, formFields, mediaTypes('consumes'));

  const all = entries(get(operation.value, 'responses')).filter(([status]) => !status.startsWith('x-'));
  const hasSuccess = all.some(([status]) => /^[23]/.test(status));
  const responses = all.flatMap(([status, value]): Response[] => {
    const response = context.object(value, context.child(operation, 'responses', status));
    if (!response) return [];
    const result = createResponse(status, hasSuccess, response);
    const schema = get(response.value, 'schema');
    if (schema !== undefined) {
      const schemaAt = context.child(response, 'schema');
      const type = context.converter.convert(schema, schemaAt);
      result.content = mediaTypes('produces').map((m) => media(m, type, schemaAt));
    }
    result.headers = readHeaders(context, response, (header) =>
      context.converter.convert(withoutParameterKeywords(header.value), header),
    );
    return [withDescription(result, response.value)];
  });

  const result = createOperation({
    ...operationMetadata(operation.value),
    id: context.operationId(verb, path, operation),
    kind: 'http',
    label: `${verb} ${path}`,
    group: path,
    method: verb,
    path,
    parameters,
    responses,
    security: readSecurity(get(operation.value, 'security')) ?? defaultSecurity,
    source: source(operation),
  });
  if (request) result.request = request;
  return result;
}

function readParameter(context: ReaderContext, value: unknown, at: Position): Parameter | undefined {
  const identity = parameterIdentity(context, value, at);
  if (!identity) return undefined;
  const type = context.converter.convert(withoutParameterKeywords(value), at);
  const parameter: Parameter = {
    ...identity,
    required: identity.in === 'path' || get(value, 'required') === true,
    deprecated: get(value, 'x-deprecated') === true,
    type,
    source: source(at),
  };
  const format = getString(value, 'collectionFormat') ?? 'csv';
  const [style, explode] = (Object.hasOwn(STYLES, format) ? STYLES[format]! : STYLES.csv!)(identity.in);
  const encoded = serialization(context.converter.resolve(type), style, explode);
  if (encoded !== undefined) parameter.serialization = encoded;
  return withDescription(parameter, value);
}

/** Swagger 2.0 mixes the schema of a parameter with the parameter itself; `required` means something else there. */
function withoutParameterKeywords(value: unknown): unknown {
  const { required: _required, name: _name, in: _in, ...schema } = value as Record<string, unknown>;
  return schema;
}

function readForm(
  context: ReaderContext,
  fields: { value: unknown; at: Position }[],
  consumes: string[],
): RequestBody {
  const properties = fields.map(({ value, at }): Property => {
    const property: Property = {
      name: getString(value, 'name') ?? '',
      type: context.converter.convert(withoutParameterKeywords(value), at),
      required: get(value, 'required') === true,
      source: source(at),
    };
    return property;
  });
  const type: ObjectType = { kind: 'object', properties, additional: true };
  const declared = consumes.filter((m) => FORM_TYPES.includes(m));
  const hasFile = fields.some(({ value }) => getString(value, 'type') === 'file');
  const mediaTypes = declared.length > 0 ? declared : [hasFile ? FORM_TYPES[0]! : FORM_TYPES[1]!];
  return {
    required: properties.some((p) => p.required),
    content: mediaTypes.map((m) => media(m, type, fields[0]!.at)),
    source: source(fields[0]!.at),
  };
}

function readSecuritySchemes(context: ReaderContext, schemes: unknown): SecurityScheme[] {
  return entries(schemes).flatMap(([name, value]): SecurityScheme[] => {
    const scheme = context.object(value, context.child(ROOT, 'securityDefinitions', name));
    if (!scheme) return [];
    const at = source(scheme);
    switch (getString(scheme.value, 'type')) {
      case 'basic':
        return [{ name, type: 'http', attributes: [{ name: 'scheme', value: 'basic' }], source: at }];
      case 'apiKey':
        return [
          {
            name,
            type: 'apiKey',
            attributes: [
              { name: 'location', value: getString(scheme.value, 'in') ?? '' },
              { name: 'name', value: getString(scheme.value, 'name') ?? '' },
            ],
            source: at,
          },
        ];
      case 'oauth2': {
        const flow = getString(scheme.value, 'flow') ?? '';
        const flowName = Object.hasOwn(FLOW_NAMES, flow) ? FLOW_NAMES[flow]! : flow;
        return [
          {
            name,
            type: 'oauth2',
            attributes: [{ name: `${flowName} flow`, value: flowUrls(scheme.value) }],
            source: at,
          },
        ];
      }
      default:
        context.report(
          'error',
          'invalid-security-scheme',
          `Security scheme "${name}" has an unknown type.`,
          scheme,
        );
        return [];
    }
  });
}

function strings(value: unknown): string[] {
  return list(value).filter((v): v is string => typeof v === 'string');
}
