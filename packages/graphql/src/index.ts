import {
  type ApiComparePlugin,
  type ApiDocument,
  collectReferences,
  createDocument,
  createOperation,
  type Diagnostic,
  type FormatAdapter,
  type JsonValue,
  type NamedType,
  type ObjectType,
  type Operation,
  type OperationKind,
  type Parameter,
  type Property,
  SpecParseError,
  type SpecSource,
  type TypeNode,
  validateDocument,
} from '@apicompare/core';
import {
  buildClientSchema,
  buildSchema,
  type GraphQLArgument,
  type GraphQLDirective,
  GraphQLError,
  type GraphQLField,
  type GraphQLInputField,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLSchema,
  type GraphQLType,
  isEnumType,
  isInputObjectType,
  isInterfaceType,
  isIntrospectionType,
  isListType,
  isNonNullType,
  isObjectType,
  isScalarType,
  isSpecifiedDirective,
  isSpecifiedScalarType,
  isUnionType,
  validateSchema,
  valueFromASTUntyped,
} from 'graphql';

const DEFINITION =
  /(?:^|\n)[ \t]*(?:extend[ \t]+)?(?:type|interface|input|union|enum|scalar|directive|schema)[ \t]+[@{\w]/;
/** Far beyond any real schema; stops pathological input early. */
const MAX_TOKENS = 2_000_000;

export const graphqlAdapter: FormatAdapter = {
  id: 'graphql',
  name: 'GraphQL',
  extensions: ['.graphql', '.graphqls', '.gql'],
  detect({ content, uri }) {
    if (/^\s*\{/.test(content)) return /"__schema"[ \t]*:/.test(content) ? 0.95 : 0;
    if (!DEFINITION.test(content)) return 0;
    return /\.(graphqls?|gql)$/i.test(uri ?? '') ? 0.95 : 0.6;
  },
  async parse(source) {
    const diagnostics: Diagnostic[] = [];
    const schema = loadSchema(source, diagnostics);
    for (const error of validateSchema(schema)) diagnostics.push(toDiagnostic(error, 'warning'));
    const document = new Reader(schema).read();
    document.diagnostics = [...diagnostics, ...validateDocument(document)];
    return document;
  },
};

export const graphqlPlugin: ApiComparePlugin = { name: '@apicompare/graphql', adapters: [graphqlAdapter] };

function loadSchema({ content, uri }: SpecSource, diagnostics: Diagnostic[]): GraphQLSchema {
  try {
    if (/^\s*\{/.test(content)) {
      const json = JSON.parse(content);
      return buildClientSchema(json.data ?? json, { assumeValid: false });
    }
    return buildSchema(content, { maxTokens: MAX_TOKENS });
  } catch (error) {
    const message = (error as Error).message;
    // Subgraph schemas use directives that the gateway defines (`@key`, `@shareable`). That is not an error.
    if (
      /^Unknown directive /m.test(message) &&
      message.split('\n\n').every((m) => m.startsWith('Unknown directive '))
    ) {
      diagnostics.push({ severity: 'info', code: 'unknown-directive', message: message.split('\n')[0]! });
      return buildSchema(content, { maxTokens: MAX_TOKENS, assumeValidSDL: true });
    }
    throw new SpecParseError(
      `${uri ?? 'The document'} is not a valid GraphQL schema: ${message.split('\n')[0]}`,
      [toDiagnostic(error as Error, 'error')],
      uri,
    );
  }
}

function toDiagnostic(error: Error, severity: Diagnostic['severity']): Diagnostic {
  const line = error instanceof GraphQLError ? error.locations?.[0]?.line : undefined;
  return { severity, code: 'graphql', message: error.message, ...(line !== undefined && { line }) };
}

class Reader {
  /** Root types are represented by operations. They only appear as types when something returns them. */
  private readonly roots: ReadonlyMap<GraphQLNamedType, [OperationKind, string]>;
  private readonly referencedRoots = new Set<GraphQLNamedType>();

  constructor(private readonly schema: GraphQLSchema) {
    const roots = new Map<GraphQLNamedType, [OperationKind, string]>();
    for (const [type, kind, name] of [
      [schema.getQueryType(), 'query', 'Query'],
      [schema.getMutationType(), 'mutation', 'Mutation'],
      [schema.getSubscriptionType(), 'subscription', 'Subscription'],
    ] as const) {
      if (type) roots.set(type, [kind, name]);
    }
    this.roots = roots;
  }

  read(): ApiDocument {
    const operations: Operation[] = [];
    for (const [type, [kind, name]] of this.roots) {
      for (const field of Object.values((type as GraphQLObjectType).getFields())) {
        operations.push(this.operation(field, kind, name));
      }
    }
    for (const directive of this.schema.getDirectives()) {
      if (!isSpecifiedDirective(directive)) operations.push(this.directive(directive));
    }
    const types = Object.values(this.schema.getTypeMap())
      .filter((t) => !isIntrospectionType(t) && !isSpecifiedScalarType(t) && !this.roots.has(t))
      .map((t) => this.namedType(t));
    for (const root of this.referencedRoots) {
      types.push({
        name: root.name,
        type: { kind: 'object', properties: [], additional: true },
        exposed: [],
      });
    }
    exposeUnreachable(types, operations);
    return createDocument({
      format: 'graphql',
      formatVersion: '',
      info: { title: this.schema.description?.split('\n')[0] ?? 'GraphQL schema', version: '' },
      semantics: { nominalTypes: true, nullableInputIsOptional: true, origin: 'specified' },
      operations,
      types,
    });
  }

  private operation(field: GraphQLField, kind: OperationKind, root: string): Operation {
    return createOperation({
      id: `${root}.${field.name}`,
      kind,
      label: `${root}.${field.name}`,
      group: root,
      deprecated: field.deprecationReason != null,
      parameters: field.args.map((a) => this.argument(a)),
      responses: [
        {
          status: 'result',
          outcome: 'success',
          headers: [],
          content: [{ mediaType: '*', type: this.typeOf(field.type) }],
        },
      ],
      ...described(field),
      ...sourced(field),
    });
  }

  private directive(directive: GraphQLDirective): Operation {
    return createOperation({
      id: `@${directive.name}`,
      kind: 'directive',
      label: `@${directive.name}`,
      group: '@',
      parameters: directive.args.map((a) => this.argument(a)),
      attributes: [
        { name: 'locations', value: [...directive.locations].sort() },
        { name: 'repeatable', value: directive.isRepeatable },
      ],
      ...described(directive),
      ...sourced(directive),
    });
  }

  private argument(argument: GraphQLArgument): Parameter {
    return {
      name: argument.name,
      in: 'argument',
      required: isNonNullType(argument.type) && argument.default === undefined,
      deprecated: argument.deprecationReason != null,
      type: withDefault(this.typeOf(argument.type), argument),
      ...described(argument),
      ...sourced(argument),
    };
  }

  private typeOf(type: GraphQLType): TypeNode {
    if (isNonNullType(type)) {
      const { nullable: _, ...node } = this.typeOf(type.ofType);
      return node as TypeNode;
    }
    if (isListType(type)) return { kind: 'array', items: this.typeOf(type.ofType), nullable: true };
    if (isSpecifiedScalarType(type)) return { ...builtInScalar(type.name), nullable: true };
    if (this.roots.has(type as GraphQLNamedType)) this.referencedRoots.add(type as GraphQLNamedType);
    return { kind: 'ref', name: (type as GraphQLNamedType).name, nullable: true };
  }

  private namedType(type: GraphQLNamedType): NamedType {
    const base = { name: type.name, ...sourced(type) };
    const common = described(type);
    if (isScalarType(type)) {
      const node: TypeNode = { kind: 'scalar', scalar: 'custom', name: type.name, ...common };
      if (type.specifiedByURL) node.opaque = [{ name: 'specifiedBy', value: type.specifiedByURL }];
      return { ...base, type: node, exposed: [] };
    }
    if (isEnumType(type)) {
      const values = type.getValues().map((v) => ({
        value: v.name,
        ...(v.deprecationReason != null && { deprecated: true }),
        ...described(v),
      }));
      return { ...base, type: { kind: 'enum', values, ...common }, exposed: [] };
    }
    if (isUnionType(type)) {
      const variants = type.getTypes().map((t): TypeNode => ({ kind: 'ref', name: t.name }));
      return { ...base, type: { kind: 'union', mode: 'one', variants, ...common }, exposed: ['output'] };
    }
    if (isInputObjectType(type)) {
      const node: ObjectType = {
        kind: 'object',
        flavor: 'input',
        additional: false,
        properties: Object.values(type.getFields()).map((f) => this.inputField(f)),
        ...common,
      };
      if (type.isOneOf) node.opaque = [{ name: '@oneOf', value: true }];
      return { ...base, type: node, exposed: ['input'] };
    }
    if (isObjectType(type) || isInterfaceType(type)) {
      const node: ObjectType = {
        kind: 'object',
        flavor: isObjectType(type) ? 'object' : 'interface',
        additional: false,
        properties: Object.values(type.getFields()).map((f) => this.outputField(f)),
        ...common,
      };
      const interfaces = type.getInterfaces().map((i) => i.name);
      if (interfaces.length > 0) node.implements = interfaces;
      return { ...base, type: node, exposed: ['output'] };
    }
    return { ...base, type: { kind: 'any' }, exposed: [] };
  }

  private inputField(field: GraphQLInputField): Property {
    return {
      name: field.name,
      required: isNonNullType(field.type) && field.default === undefined,
      type: withDefault(this.typeOf(field.type), field),
      ...(field.deprecationReason != null && { deprecated: true }),
      ...described(field),
      ...sourced(field),
    };
  }

  private outputField(field: GraphQLField): Property {
    return {
      name: field.name,
      // A selected field is always present; whether it can be null is a separate question.
      required: true,
      type: this.typeOf(field.type),
      ...(field.args.length > 0 && { arguments: field.args.map((a) => this.argument(a)) }),
      ...(field.deprecationReason != null && { deprecated: true }),
      ...described(field),
      ...sourced(field),
    };
  }
}

/**
 * How an enum is used follows from the fields and arguments that mention it. One that nothing mentions, as in
 * a partial schema, has to be compared for both directions.
 */
function exposeUnreachable(types: NamedType[], operations: Operation[]): void {
  const mentioned = new Set<string>();
  for (const { type } of types) collectReferences(type, mentioned);
  for (const operation of operations) {
    for (const p of operation.parameters) collectReferences(p.type, mentioned);
    for (const r of operation.responses) for (const c of r.content) collectReferences(c.type, mentioned);
  }
  for (const type of types) {
    if (type.type.kind === 'enum' && !mentioned.has(type.name)) type.exposed = ['input', 'output'];
  }
}

function builtInScalar(name: string): TypeNode {
  switch (name) {
    case 'Int':
      return { kind: 'scalar', scalar: 'integer', name };
    case 'Float':
      return { kind: 'scalar', scalar: 'number', name };
    case 'Boolean':
      return { kind: 'scalar', scalar: 'boolean', name };
    default:
      return { kind: 'scalar', scalar: 'string', name };
  }
}

function withDefault(node: TypeNode, element: GraphQLArgument | GraphQLInputField): TypeNode {
  const { default: value } = element;
  if (value === undefined) return node;
  const literal = value.literal === undefined ? value.value : valueFromASTUntyped(value.literal);
  return { ...node, default: (literal ?? null) as JsonValue };
}

function described(element: { description?: string | null | undefined }): { description?: string } {
  return element.description ? { description: element.description } : {};
}

/** GraphQL has no pointers into the document, so sources are line references. */
function sourced(element: {
  astNode?: { loc?: { startToken: { line: number } } | undefined } | null | undefined;
}): {
  source?: string;
} {
  const line = element.astNode?.loc?.startToken.line;
  return line === undefined ? {} : { source: `L${line}` };
}
