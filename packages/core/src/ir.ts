/**
 * The format-neutral intermediate representation (IR).
 *
 * Every adapter lowers its source format into an {@link ApiDocument}; the comparison engine only ever sees
 * this model. Three properties matter:
 *
 *  1. It is plain JSON. Collections are arrays of named entries, never objects keyed by user input, so names
 *     such as `__proto__` or `constructor` in a specification cannot collide with JavaScript internals.
 *  2. Shared schemas stay shared. A `$ref`, a GraphQL type name or a protobuf message reference becomes a
 *     {@link RefType}, which lets the engine report one change once and attribute it to every operation.
 *  3. Nothing is dropped silently. Constraints the model cannot reason about are kept in `opaque`, so a change
 *     to them surfaces as "needs review" instead of disappearing.
 */

export const IR_VERSION = 1;

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** Data flow, seen from the API provider. `input` travels client -> server, `output` travels server -> client. */
export type Direction = 'input' | 'output';

export interface ApiDocument {
  irVersion: typeof IR_VERSION;
  /** Adapter identifier, for example `openapi`. */
  format: string;
  /** Version of the source format, for example `3.1.0`. */
  formatVersion: string;
  info: ApiInfo;
  semantics: DocumentSemantics;
  servers: Server[];
  operations: Operation[];
  types: NamedType[];
  securitySchemes: SecurityScheme[];
  diagnostics: Diagnostic[];
}

export interface ApiInfo {
  title: string;
  version: string;
  description?: string;
}

/** Format-level facts that change how a structural difference has to be interpreted. */
export interface DocumentSemantics {
  /** Type names are visible to clients (GraphQL fragments, generated protobuf classes). */
  nominalTypes: boolean;
  /** A nullable input is also an optional input, so both facets describe one edit (GraphQL). */
  nullableInputIsOptional: boolean;
  /** Whether the document describes traffic that was specified or traffic that was observed. */
  origin: 'specified' | 'observed';
}

export interface NamedType {
  name: string;
  type: TypeNode;
  source?: string;
  /**
   * Directions in which consumers use this type independently of any operation, for example a standalone JSON
   * Schema or a protobuf message that no RPC mentions. An empty list means that consumers can refer to the
   * type by name, but that only operations determine how it is used. Absent for internal building blocks such
   * as OpenAPI components.
   */
  exposed?: Direction[];
}

export type OperationKind =
  'http' | 'webhook' | 'query' | 'mutation' | 'subscription' | 'directive' | 'rpc' | 'send' | 'receive';

export interface Operation {
  /** Identity used to match operations across versions. Path parameter names are erased from it. */
  id: string;
  kind: OperationKind;
  /** Human-readable name, for example `GET /users/{id}`. */
  label: string;
  /** Container used for grouping and rename detection: path, service, root type or channel. */
  group: string;
  method?: string;
  path?: string;
  operationId?: string;
  summary?: string;
  description?: string;
  tags: string[];
  deprecated: boolean;
  /** Announced removal date (ISO 8601), when the format carries one. */
  sunset?: string;
  parameters: Parameter[];
  request?: RequestBody;
  responses: Response[];
  /**
   * Alternatives (OR) of scheme combinations (AND). An empty array means the operation is public; an empty
   * alternative means anonymous access is one of the accepted options.
   */
  security: SecurityAlternative[];
  /** Format-specific facts compared by value, for example gRPC streaming flags. */
  attributes: Attribute[];
  source?: string;
}

export interface Attribute {
  name: string;
  value: JsonValue;
}

export type ParameterLocation = 'path' | 'query' | 'header' | 'cookie' | 'argument';

export interface Parameter {
  name: string;
  in: ParameterLocation;
  required: boolean;
  deprecated: boolean;
  type: TypeNode;
  /** Canonical wire serialisation, for example `form,explode`. */
  serialization?: string;
  description?: string;
  source?: string;
}

export interface MediaContent {
  mediaType: string;
  type: TypeNode;
  source?: string;
}

export interface RequestBody {
  required: boolean;
  content: MediaContent[];
  description?: string;
  source?: string;
}

export interface Response {
  /** HTTP status (`200`, `4XX`, `default`) or a format-specific outcome such as `result`. */
  status: string;
  outcome: 'success' | 'error' | 'other';
  content: MediaContent[];
  headers: Parameter[];
  description?: string;
  source?: string;
}

export interface SecurityRequirement {
  scheme: string;
  scopes: string[];
}

export type SecurityAlternative = SecurityRequirement[];

export interface SecurityScheme {
  name: string;
  type: string;
  /** Everything a client has to know to authenticate, compared by value. */
  attributes: Attribute[];
  source?: string;
}

export interface Server {
  url: string;
  description?: string;
  source?: string;
}

export interface Diagnostic {
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  pointer?: string;
  line?: number;
}

// --- Types -----------------------------------------------------------------------------------------------

export type TypeNode =
  | AnyType
  | NeverType
  | ScalarType
  | EnumType
  | ObjectType
  | ArrayType
  | UnionType
  | IntersectionType
  | RefType;

export type TypeKind = TypeNode['kind'];

export interface TypeCommon {
  /** `null` is an accepted value in addition to whatever the node describes. */
  nullable?: boolean;
  title?: string;
  description?: string;
  deprecated?: boolean;
  default?: JsonValue;
  source?: string;
  /** Constraints the engine cannot reason about, kept verbatim so that changes to them are still reported. */
  opaque?: Attribute[];
}

export interface AnyType extends TypeCommon {
  kind: 'any';
}

export interface NeverType extends TypeCommon {
  kind: 'never';
}

/** There is no `null` scalar: the type that only accepts `null` is a nullable {@link NeverType}. */
export type ScalarName = 'string' | 'integer' | 'number' | 'boolean' | 'bytes' | 'custom';

export interface Bound {
  value: number;
  exclusive: boolean;
}

export interface ScalarType extends TypeCommon {
  kind: 'scalar';
  scalar: ScalarName;
  /** Name of a custom scalar such as GraphQL `DateTime`. */
  name?: string;
  format?: string;
  /** Wire encoding when it is part of the contract, for example protobuf `sint32`. */
  encoding?: string;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: Bound;
  maximum?: Bound;
  multipleOf?: number;
}

export interface EnumValue {
  value: JsonValue;
  /** Wire number for formats that encode enums numerically. */
  number?: number;
  deprecated?: boolean;
  description?: string;
}

export interface EnumType extends TypeCommon {
  kind: 'enum';
  values: EnumValue[];
  encoding?: string;
  /** Numbers and names that must never be reused (protobuf `reserved`). */
  reserved?: Reserved;
}

export interface Property {
  name: string;
  type: TypeNode;
  required: boolean;
  deprecated?: boolean;
  /** `read` properties exist only in output, `write` properties only in input. */
  access?: 'read' | 'write';
  /** Wire identity (protobuf field number). When present it wins over the name for matching. */
  tag?: number;
  /** Mutually exclusive group (protobuf `oneof`). */
  group?: string;
  /** Field arguments (GraphQL). Always input, whatever the direction of the enclosing type. */
  arguments?: Parameter[];
  description?: string;
  source?: string;
  /** Name of the composed schema that declared this property, when it was inherited through `allOf`. */
  declaredIn?: string;
}

export interface Reserved {
  names: string[];
  /** Inclusive ranges. */
  ranges: [number, number][];
}

export interface ObjectType extends TypeCommon {
  kind: 'object';
  properties: Property[];
  /** `true`: unknown properties are allowed; `false`: rejected; a node: allowed when they match. */
  additional: boolean | TypeNode;
  /** Type of the keys when the object is used as a map with restricted keys. */
  keys?: TypeNode;
  minProperties?: number;
  maxProperties?: number;
  /** Named schemas that were flattened into this object. */
  composedOf?: string[];
  /** Nominal supertypes (GraphQL interfaces). */
  implements?: string[];
  /** Distinguishes `object`, `interface` and `input` in GraphQL. */
  flavor?: string;
  reserved?: Reserved;
}

export interface ArrayType extends TypeCommon {
  kind: 'array';
  items: TypeNode;
  /** Positional item types; `items` then describes the rest. */
  prefix?: TypeNode[];
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
}

export interface UnionType extends TypeCommon {
  kind: 'union';
  /** `one`: exactly one variant matches; `any`: at least one does. */
  mode: 'one' | 'any';
  variants: TypeNode[];
  discriminator?: Discriminator;
}

export interface Discriminator {
  property: string;
  /** Discriminator value -> type name. */
  mapping: { value: string; type: string }[];
}

export interface IntersectionType extends TypeCommon {
  kind: 'intersection';
  members: TypeNode[];
}

export interface RefType extends TypeCommon {
  kind: 'ref';
  name: string;
}

/** Constructs a document with every collection present. Intended for adapters and tests. */
export function createDocument(
  init: Pick<ApiDocument, 'format' | 'formatVersion'> & Partial<ApiDocument>,
): ApiDocument {
  return {
    irVersion: IR_VERSION,
    format: init.format,
    formatVersion: init.formatVersion,
    info: init.info ?? { title: 'Untitled API', version: '0.0.0' },
    semantics: {
      nominalTypes: false,
      nullableInputIsOptional: false,
      origin: 'specified',
      ...init.semantics,
    },
    servers: init.servers ?? [],
    operations: init.operations ?? [],
    types: init.types ?? [],
    securitySchemes: init.securitySchemes ?? [],
    diagnostics: init.diagnostics ?? [],
  };
}

export function createOperation(
  init: Pick<Operation, 'id' | 'kind' | 'label'> & Partial<Operation>,
): Operation {
  return {
    group: init.group ?? init.id,
    tags: [],
    deprecated: false,
    parameters: [],
    responses: [],
    security: [],
    attributes: [],
    ...init,
  };
}
