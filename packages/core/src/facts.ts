import type { Direction, JsonValue } from './ir.js';

/**
 * Every structural difference the engine can observe. A fact states *what* changed; whether that is a problem
 * is decided afterwards by rules.
 */
export const CHANGE_CODES = [
  'api.version.changed',
  'server.added',
  'server.removed',
  'security-scheme.added',
  'security-scheme.removed',
  'security-scheme.changed',
  'security-scheme.renamed',
  'operation.added',
  'operation.removed',
  'operation.renamed',
  'operation.deprecated',
  'operation.undeprecated',
  'operation.id.changed',
  'operation.attribute.changed',
  'operation.path-parameter.renamed',
  'parameter.added',
  'parameter.removed',
  'parameter.moved',
  'parameter.became-required',
  'parameter.became-optional',
  'parameter.serialization.changed',
  'parameter.deprecated',
  'request.added',
  'request.removed',
  'request.became-required',
  'request.became-optional',
  'request.media-type.added',
  'request.media-type.removed',
  'response.added',
  'response.removed',
  'response.status.changed',
  'response.media-type.added',
  'response.media-type.removed',
  'response.header.added',
  'response.header.removed',
  'response.header.became-optional',
  'response.header.became-required',
  'security.added',
  'security.removed',
  'security.alternative.added',
  'security.alternative.removed',
  'security.scopes.added',
  'security.scopes.removed',
  'type.added',
  'type.removed',
  'type.renamed',
  'type.reference.changed',
  'type.unreferenced.changed',
  'type.changed',
  'type.format.changed',
  'type.encoding.changed',
  'type.flavor.changed',
  'type.interface.added',
  'type.interface.removed',
  'nullability.added',
  'nullability.removed',
  'default.changed',
  'constraint.tightened',
  'constraint.relaxed',
  'constraint.changed',
  'constraint.opaque.changed',
  'enum.value.added',
  'enum.value.removed',
  'enum.value.renamed',
  'enum.value.renumbered',
  'enum.value.deprecated',
  'property.added',
  'property.removed',
  'property.renamed',
  'property.became-required',
  'property.became-optional',
  'property.access.restricted',
  'property.access.relaxed',
  'property.deprecated',
  'property.tag.changed',
  'property.group.changed',
  'object.additional.restricted',
  'object.additional.allowed',
  'union.variant.added',
  'union.variant.removed',
  'union.discriminator.changed',
  'documentation.changed',
] as const;

export type KnownChangeCode = (typeof CHANGE_CODES)[number];

/** Plugins may introduce codes of their own, conventionally prefixed with the plugin name. */
export type ChangeCode = KnownChangeCode | (string & {});

export type LocationSection =
  'parameter' | 'request' | 'response' | 'response-header' | 'security' | 'server' | 'security-scheme';

/** Where a change happened, in terms of the API rather than of the source document. */
export interface ChangeLocation {
  scope: 'api' | 'operation' | 'type';
  /** Operation id, type name, or `api`. */
  owner: string;
  /** Display form of the owner. */
  label: string;
  section?: LocationSection;
  /** Parameter or header name. */
  name?: string;
  parameterIn?: string;
  status?: string;
  mediaType?: string;
  /** Path inside the type: property names, `[]` for items, `{*}` for map values, `<Variant>` for variants. */
  path: string[];
}

export interface ChangeFact {
  code: ChangeCode;
  location: ChangeLocation;
  direction?: Direction;
  before?: JsonValue;
  after?: JsonValue;
  /** Code-specific context consulted by rules. */
  details: Record<string, JsonValue>;
  sources: { old?: string; new?: string };
  /** Usage-graph nodes the fact was observed from; used to compute the operations it affects. */
  origins: number[];
}

/** One-line form such as `GET /users/{id} › response 200 › address.city`. */
export function formatLocation(location: ChangeLocation): string {
  const parts = [location.label];
  switch (location.section) {
    case 'parameter':
      parts.push(`${location.parameterIn ?? ''} parameter ${location.name}`.trim());
      break;
    case 'request':
      parts.push(withMedia('request', location.mediaType));
      break;
    case 'response':
      parts.push(withMedia(responseLabel(location.status), location.mediaType));
      break;
    case 'response-header':
      parts.push(`${responseLabel(location.status)} header ${location.name}`);
      break;
    case 'security':
      parts.push('security');
      break;
    default:
      if (location.name) parts.push(location.name);
  }
  if (location.path.length > 0) parts.push(formatPath(location.path));
  return parts.filter(Boolean).join(' › ');
}

export function formatPath(path: readonly string[]): string {
  let out = '';
  for (const segment of path) {
    const attached = segment.startsWith('[') || segment.startsWith('{') || segment.startsWith('(');
    out += out === '' || attached ? segment : `.${segment}`;
  }
  return out;
}

/** `response 404` for HTTP statuses; the bare name for `result` (GraphQL, RPC) and `message` (events). */
export function responseLabel(status: string | undefined): string {
  return status !== undefined && /^([1-5](\d\d|XX)|default)$/i.test(status)
    ? `response ${status}`
    : (status ?? 'result');
}

function withMedia(label: string, mediaType: string | undefined): string {
  return mediaType && mediaType !== '*' && mediaType !== 'application/json'
    ? `${label} (${mediaType})`
    : label;
}
