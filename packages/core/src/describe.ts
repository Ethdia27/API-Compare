import { type ChangeLocation, formatPath } from './facts.js';
import type { Direction, JsonValue } from './ir.js';
import type { Change } from './report.js';
import { formatValue } from './util.js';

type Describable = Pick<Change, 'code' | 'location' | 'before' | 'after' | 'details'> & {
  directions: Direction[];
};

/** Names come from the specification. A backtick or line break in one must not end the code span. */
const code = (value: JsonValue | undefined): string =>
  `\`${String(value ?? '')
    .replaceAll('`', "'")
    .replace(/\s+/g, ' ')}\``;

/** States what changed in one sentence, without judging it. */
export function describeChange(change: Describable): string {
  const { location, before, after, details } = change;
  const subject = subjectOf(location, change.directions);
  const literal = (value: JsonValue | undefined): string => code(formatValue(value));
  switch (change.code) {
    case 'api.version.changed':
      return `API version changed from ${code(before)} to ${code(after)}`;
    case 'server.added':
      return `Server ${code(after)} was added`;
    case 'server.removed':
      return `Server ${code(before)} was removed`;
    case 'security-scheme.added':
      return `Security scheme ${code(location.name)} was added`;
    case 'security-scheme.removed':
      return `Security scheme ${code(location.name)} was removed`;
    case 'security-scheme.renamed':
      return `Security scheme ${code(before)} was renamed to ${code(after)}`;
    case 'security-scheme.changed':
      return `Security scheme ${code(details.scheme)} changed its ${details.attribute}`;
    case 'operation.added':
      return `${code(location.label)} was added`;
    case 'operation.removed':
      return `${code(location.label)} was removed`;
    case 'operation.renamed':
      return `${code(before)} was replaced by ${code(after)}`;
    case 'operation.deprecated':
      return `${code(location.label)} was deprecated${details.sunset ? `, sunset on ${details.sunset}` : ''}`;
    case 'operation.undeprecated':
      return `${code(location.label)} is no longer deprecated`;
    case 'operation.id.changed':
      return after === null
        ? `Operation id ${code(before)} was removed`
        : `Operation id changed from ${code(before)} to ${code(after)}`;
    case 'operation.attribute.changed':
      return `${code(details.attribute)} of ${code(location.label)} changed from ${literal(before)} to ${literal(after)}`;
    case 'operation.path-parameter.renamed':
      return `Path parameter ${code(before)} was renamed to ${code(after)}`;
    case 'parameter.added':
      return `${details.required ? 'Required' : 'Optional'} ${parameterOf(location, details)} was added`;
    case 'parameter.removed':
      return `${capital(parameterOf(location, details))} was removed`;
    case 'parameter.moved':
      return `Parameter ${code(details.parameter)} moved from ${before} to ${after}`;
    case 'parameter.became-required':
      return `${capital(parameterOf(location, details))} became required`;
    case 'parameter.became-optional':
      return `${capital(parameterOf(location, details))} became optional`;
    case 'parameter.serialization.changed':
      return `Serialisation of ${parameterOf(location, details)} changed from ${code(before)} to ${code(after)}`;
    case 'parameter.deprecated':
      return `${capital(parameterOf(location, details))} was deprecated`;
    case 'request.added':
      return `${details.required ? 'A required' : 'An optional'} request body was added`;
    case 'request.removed':
      return 'The request body was removed';
    case 'request.became-required':
      return 'The request body became required';
    case 'request.became-optional':
      return 'The request body became optional';
    case 'request.media-type.added':
      return `Request media type ${code(after)} was added`;
    case 'request.media-type.removed':
      return `Request media type ${code(before)} was removed`;
    case 'response.added':
      return `Response ${code(after)} was added`;
    case 'response.removed':
      return `Response ${code(before)} was removed`;
    case 'response.status.changed':
      return `Success status changed from ${code(before)} to ${code(after)}`;
    case 'response.media-type.added':
      return `Response media type ${code(after)} was added`;
    case 'response.media-type.removed':
      return `Response media type ${code(before)} was removed`;
    case 'response.header.added':
      return `Response header ${code(details.header)} was added`;
    case 'response.header.removed':
      return `Response header ${code(details.header)} was removed`;
    case 'response.header.became-optional':
      return `Response header ${code(details.header)} is no longer guaranteed`;
    case 'response.header.became-required':
      return `Response header ${code(details.header)} is now guaranteed`;
    case 'security.added':
      return `Authentication became mandatory: ${code(after)}`;
    case 'security.removed':
      return `Authentication is no longer required (was ${code(before)})`;
    case 'security.alternative.added':
      return `Authentication with ${code(after)} is now also accepted`;
    case 'security.alternative.removed':
      return `Authentication with ${code(before)} is no longer accepted`;
    case 'security.scopes.added':
      return `Additional permissions are required: ${listOf(details.scopes)}`;
    case 'security.scopes.removed':
      return `Permissions are no longer required: ${listOf(details.scopes)}`;
    case 'type.added':
      return `Type ${code(after)} was added`;
    case 'type.removed':
      return `Type ${code(before)} was removed`;
    case 'type.renamed':
      return `Type ${code(before)} was renamed to ${code(after)}`;
    case 'type.unreferenced.changed':
      return `Type ${code(before)}, which no operation uses, changed`;
    case 'type.reference.changed':
      return `${subject} now refers to ${code(after)} instead of ${code(before)}`;
    case 'type.changed':
      return `${subject} changed type from ${code(before)} to ${code(after)}`;
    case 'type.encoding.changed':
      return `${subject} changed its wire type from ${code(details.from)} to ${code(details.to)}`;
    case 'type.format.changed':
      if (before === null) return `${subject} now has format ${code(after)}`;
      if (after === null) return `${subject} no longer has format ${code(before)}`;
      return `${subject} changed format from ${code(before)} to ${code(after)}`;
    case 'type.flavor.changed':
      return `${subject} changed from ${code(before)} to ${code(after)}`;
    case 'type.interface.added':
      return `${subject} now implements ${code(after)}`;
    case 'type.interface.removed':
      return `${subject} no longer implements ${code(before)}`;
    case 'nullability.added':
      return `${subject} can now be null`;
    case 'nullability.removed':
      return `${subject} can no longer be null`;
    case 'default.changed':
      if (!details.hadDefault) return `${subject} now has the default ${literal(after)}`;
      if (!details.hasDefault) return `${subject} no longer has the default ${literal(before)}`;
      return `Default of ${lower(subject)} changed from ${literal(before)} to ${literal(after)}`;
    case 'constraint.tightened':
    case 'constraint.relaxed':
    case 'constraint.changed':
      if (before === null) return `${subject} now has ${code(details.keyword)} ${literal(after)}`;
      if (after === null) return `${subject} no longer has ${code(details.keyword)} ${literal(before)}`;
      return `${code(details.keyword)} of ${lower(subject)} changed from ${literal(before)} to ${literal(after)}`;
    case 'constraint.opaque.changed':
      return `${code(details.keyword)} of ${lower(subject)} ${details.added ? 'was added' : details.removed ? 'was removed' : 'changed'}`;
    case 'enum.value.added':
      return `Enum value ${literal(after)} was added to ${lower(subject)}`;
    case 'enum.value.removed':
      return `Enum value ${literal(before)} was removed from ${lower(subject)}`;
    case 'enum.value.renamed':
      return `Enum value ${literal(before)} was renamed to ${literal(after)}`;
    case 'enum.value.renumbered':
      return `Enum value ${literal(details.value)} changed its number from ${code(before)} to ${code(after)}`;
    case 'enum.value.deprecated':
      return `Enum value ${literal(after)} was deprecated`;
    case 'property.added':
      return `${details.required && change.directions.includes('input') ? 'Required field' : 'Field'} ${fieldOf(location)} was added`;
    case 'property.removed':
      return `Field ${fieldOf(location)} was removed`;
    case 'property.renamed':
      return `Field ${code(before)} was renamed to ${code(after)}`;
    case 'property.became-required':
      return `Field ${fieldOf(location)} ${isInput(change.directions) ? 'became required' : 'is now always present'}`;
    case 'property.became-optional':
      return `Field ${fieldOf(location)} ${isInput(change.directions) ? 'became optional' : 'is no longer always present'}`;
    case 'property.access.restricted':
      return `Field ${fieldOf(location)} became ${code(`${after}-only`)}`;
    case 'property.access.relaxed':
      return `Field ${fieldOf(location)} is no longer ${code(`${before}-only`)}`;
    case 'property.deprecated':
      return `Field ${fieldOf(location)} was deprecated`;
    case 'property.tag.changed':
      return `Field ${fieldOf(location)} changed its number from ${code(before)} to ${code(after)}`;
    case 'property.group.changed':
      if (before === null) return `Field ${fieldOf(location)} moved into oneof ${code(after)}`;
      if (after === null) return `Field ${fieldOf(location)} moved out of oneof ${code(before)}`;
      return `Field ${fieldOf(location)} moved from oneof ${code(before)} to ${code(after)}`;
    case 'object.additional.restricted':
      return `${subject} ${after === false ? 'no longer accepts unknown fields' : 'now restricts the type of unknown fields'}`;
    case 'object.additional.allowed':
      return `${subject} now allows ${after === true ? 'any' : 'typed'} additional fields`;
    case 'union.variant.added':
      return `Variant ${code(after)} was added to ${lower(subject)}`;
    case 'union.variant.removed':
      return `Variant ${code(before)} was removed from ${lower(subject)}`;
    case 'union.discriminator.changed':
      return details.aspect === 'mapping'
        ? `Discriminator value ${code(details.value)} of ${lower(subject)} changed`
        : `Discriminator of ${lower(subject)} changed from ${literal(before)} to ${literal(after)}`;
    case 'documentation.changed':
      return `Documentation of ${lower(subject)} changed`;
    default:
      return typeof details.title === 'string' ? details.title : `${subject}: ${change.code}`;
  }
}

const isInput = (directions: Direction[]): boolean => directions.includes('input') || directions.length === 0;

function subjectOf(location: ChangeLocation, directions: Direction[]): string {
  if (location.path.length > 0) return `Field ${fieldOf(location)}`;
  if (location.scope === 'type') return `Type ${code(location.label)}`;
  if (location.scope === 'api') return 'The API';
  switch (location.section) {
    case 'parameter':
      return location.parameterIn === 'argument'
        ? `Argument ${code(location.name)}`
        : `${capital(location.parameterIn ?? '')} parameter ${code(location.name)}`;
    case 'request':
      return 'The request body';
    case 'response':
      return /^(\d|default)/i.test(location.status ?? '')
        ? `The ${location.status} response body`
        : `The ${location.status ?? 'result'}`;
    case 'response-header':
      return `Response header ${code(location.name)}`;
    default:
      return directions.length === 0 ? 'The operation' : code(location.label);
  }
}

const fieldOf = (location: ChangeLocation): string => code(formatPath(location.path));

function parameterOf(location: ChangeLocation, details: Record<string, JsonValue>): string {
  const where = String(details.in ?? location.parameterIn ?? '');
  const name = code(details.parameter ?? location.name);
  return where === 'argument' ? `argument ${name}` : `${where} parameter ${name}`.trim();
}

function listOf(value: JsonValue | undefined): string {
  return Array.isArray(value) ? value.map((v) => code(v)).join(', ') : code(value);
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function lower(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}
