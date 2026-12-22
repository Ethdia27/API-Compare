import {
  type Attribute,
  type Bound,
  canonicalJson,
  type Diagnostic,
  type Discriminator,
  type EnumValue,
  type JsonValue,
  jsonEquals,
  type NamedType,
  type ObjectType,
  type Property,
  type RefType,
  type ScalarName,
  type ScalarType,
  type TypeNode,
} from '@apicompare/core';
import {
  type DocumentSet,
  entries,
  get,
  getString,
  isObject,
  type JsonObject,
  type Position,
  parsePointer,
  pointer,
} from './document.js';
import { intersect, mergeOpaque } from './merge.js';

export interface ConverterOptions {
  /**
   * Whether keywords next to `$ref` apply. True from JSON Schema 2019-09 and OpenAPI 3.1 on; earlier versions
   * ignore them, except that annotations are honoured everywhere because tools rely on it.
   */
  refSiblings: boolean;
  /** Pointer prefixes whose children are named schemas, for example `/components/schemas`. */
  containers: string[];
}

const TYPE_NAMES = new Set(['string', 'integer', 'number', 'boolean', 'array', 'object', 'null', 'file']);

const OBJECT_KEYWORDS = [
  'properties',
  'required',
  'additionalProperties',
  'patternProperties',
  'propertyNames',
  'minProperties',
  'maxProperties',
  'dependencies',
  'dependentRequired',
  'dependentSchemas',
];
const ARRAY_KEYWORDS = ['items', 'prefixItems', 'minItems', 'maxItems', 'uniqueItems', 'contains'];
const STRING_KEYWORDS = ['minLength', 'maxLength', 'pattern', 'contentEncoding', 'contentMediaType'];
const NUMBER_KEYWORDS = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'];

/** Keywords the IR has no equivalent for, by the kind of value they constrain. */
const OPAQUE_KEYWORDS = {
  object: ['patternProperties', 'dependencies', 'dependentRequired', 'dependentSchemas'],
  array: ['contains', 'minContains', 'maxContains', 'unevaluatedItems'],
  string: ['contentEncoding', 'contentMediaType', 'contentSchema'],
  any: ['not', 'if', 'then', 'else'],
};

/** Converts JSON Schema dialects into IR types. Shared schemas become named types and are converted once. */
export class SchemaConverter {
  private readonly named = new Map<string, NamedType>();
  /** Location of a schema -> its type name. */
  private readonly names = new Map<string, string>();
  /**
   * Named types that have been referred to but not converted yet. Converting them only when their content is
   * needed keeps long chains of references off the call stack, and makes the result independent of the type
   * that happens to be reached first.
   */
  private readonly pending = new Map<string, () => void>();
  private readonly inProgress = new Set<string>();
  readonly diagnostics: Diagnostic[] = [];

  constructor(
    private readonly documents: DocumentSet,
    private readonly options: ConverterOptions,
  ) {}

  get types(): NamedType[] {
    return [...this.named.values()];
  }

  /** Follows references between the types converted so far. */
  resolve(node: TypeNode): TypeNode | undefined {
    const seen = new Set<string>();
    let current: TypeNode | undefined = node;
    while (current?.kind === 'ref') {
      if (seen.has(current.name)) return undefined;
      seen.add(current.name);
      current = this.named.get(current.name)?.type;
    }
    return current;
  }

  /** Converts the schema at a position. The result is inline unless the schema is a plain reference. */
  convert(schema: unknown, at: Position): TypeNode {
    const node = this.node(schema, at);
    this.settle();
    return node;
  }

  /** Converts schemas as named types and returns references to them. Claims all names before following references. */
  define(definitions: Iterable<{ schema: unknown; at: Position; name?: string }>): RefType[] {
    const references = Array.from(definitions, ({ schema, at, name }): RefType => {
      return { kind: 'ref', name: this.register(schema, at, name) };
    });
    this.settle();
    return references;
  }

  private node(schema: unknown, at: Position): TypeNode {
    if (schema === true || schema === undefined) return { kind: 'any' };
    if (schema === false) return { kind: 'never' };
    if (!isObject(schema)) {
      this.problem('invalid-schema', 'A schema must be an object or a boolean.', at);
      return { kind: 'any' };
    }
    return this.annotate(this.combine(schema, at), schema, at);
  }

  // --- Named types ------------------------------------------------------------------------------------------

  private register(schema: unknown, at: Position, preferredName?: string): string {
    const key = `${at.uri}#${at.pointer}`;
    const known = this.names.get(key);
    if (known !== undefined) return known;
    const name = this.uniqueName(preferredName ?? this.nameFor(at), at);
    this.names.set(key, name);
    const entry: NamedType = { name, type: { kind: 'any' }, source: key };
    this.named.set(name, entry);
    this.pending.set(name, () => {
      this.pending.delete(name);
      this.inProgress.add(name);
      entry.type = this.node(schema, at);
      this.inProgress.delete(name);
    });
    return name;
  }

  /** Converts everything that is still pending, including what turns up on the way. */
  private settle(): void {
    for (const convert of this.pending.values()) convert();
  }

  private nameFor(at: Position): string {
    const segments = parsePointer(at.pointer);
    const last = segments.at(-1);
    if (last === undefined) {
      const file = at.uri.split('/').at(-1) ?? '';
      return file.replace(/\.(json|ya?ml)$/i, '').replace(/\.schema$/i, '') || '(root)';
    }
    const container = at.pointer.slice(0, at.pointer.lastIndexOf('/'));
    if (this.options.containers.includes(container)) return last;
    // A definition nested in some other schema, or a top-level entry of a shared schema file.
    const parent = segments.at(-2);
    if (parent === '$defs' || parent === 'definitions' || at.uri !== '') return last;
    return `#${at.pointer}`;
  }

  private uniqueName(name: string, at: Position): string {
    if (!this.named.has(name)) return name;
    const file = (at.uri.split('/').at(-1) ?? '').replace(/\.(json|ya?ml)$/i, '');
    const qualified = file ? `${file}.${name}` : `#${at.pointer}`;
    let candidate = qualified;
    for (let i = 2; this.named.has(candidate); i++) candidate = `${qualified}#${i}`;
    return candidate;
  }

  // --- Composition ------------------------------------------------------------------------------------------

  private combine(schema: JsonObject, at: Position): TypeNode {
    const parts: TypeNode[] = [];
    const reference = getString(schema, '$ref') ?? this.dynamicReference(schema, at);
    if (reference !== undefined) {
      const target = this.documents.resolve(at.uri, reference);
      if (!target) {
        this.documents.unresolved(reference, at);
        return { kind: 'any', opaque: [{ name: '$ref', value: reference }] };
      }
      parts.push({ kind: 'ref', name: this.register(target.value, target) });
      if (!this.options.refSiblings) return parts[0]!;
    }
    const own = this.ownKeywords(schema, at);
    if (own) parts.push(own);
    list(get(schema, 'allOf')).forEach((member, i) => {
      const node = this.node(member, { uri: at.uri, pointer: pointer(at.pointer, 'allOf', i) });
      // A member such as `{ description: "..." }` only annotates; `intersect` would discard it anyway.
      if (node.kind !== 'any' || node.opaque) parts.push(node);
    });
    for (const keyword of ['oneOf', 'anyOf'] as const) {
      const union = this.union(schema, keyword, at);
      if (union) parts.push(union);
    }
    let result = parts.length === 0 ? ({ kind: 'any' } as TypeNode) : this.intersectAll(parts);
    if (get(schema, 'unevaluatedProperties') === false) {
      if (result.kind === 'object') result = { ...result, additional: false };
      else result = withOpaque(result, [{ name: 'unevaluatedProperties', value: false }]);
    }
    const opaque = this.opaque(schema, OPAQUE_KEYWORDS.any, at);
    return opaque ? withOpaque(result, opaque) : result;
  }

  private dynamicReference(schema: JsonObject, at: Position): string | undefined {
    const reference = getString(schema, '$dynamicRef') ?? getString(schema, '$recursiveRef');
    if (reference !== undefined) {
      this.note('dynamic-reference', `Dynamic reference "${reference}" is treated as a static one.`, at);
    }
    return reference;
  }

  private intersectAll(parts: TypeNode[]): TypeNode {
    if (parts.length === 1) return parts[0]!;
    let merged: TypeNode | undefined = { kind: 'any' };
    for (const part of parts) {
      const flat = this.flatten(part);
      merged = merged && flat && intersect(merged, flat);
    }
    if (merged) return merged;
    const members = parts.flatMap((p) => (p.kind === 'intersection' && !p.opaque ? p.members : [p]));
    return { kind: 'intersection', members };
  }

  /** Replaces a reference to an object by its content, remembering which properties came from it. */
  private flatten(node: TypeNode): TypeNode | undefined {
    if (node.kind !== 'ref') return node;
    this.pending.get(node.name)?.();
    if (this.inProgress.has(node.name)) return undefined;
    let target = this.named.get(node.name)?.type;
    if (target?.kind === 'ref') target = this.flatten(target);
    else if (target?.kind === 'object') {
      target = {
        ...target,
        properties: target.properties.map((p) => ({ ...p, declaredIn: p.declaredIn ?? node.name })),
        composedOf: [...new Set([node.name, ...(target.composedOf ?? [])])],
      };
    }
    if (!target || target.kind === 'union' || target.kind === 'intersection') return undefined;
    // What was stated next to the reference applies in addition to its target.
    if (node.nullable) target = { ...target, nullable: true };
    return node.opaque ? withOpaque(target, node.opaque) : target;
  }

  private union(schema: JsonObject, keyword: 'oneOf' | 'anyOf', at: Position): TypeNode | undefined {
    const members = list(get(schema, keyword));
    if (members.length === 0) return undefined;
    let nullable = false;
    const variants: TypeNode[] = [];
    members.forEach((member, i) => {
      const node = this.node(member, { uri: at.uri, pointer: pointer(at.pointer, keyword, i) });
      if (node.kind === 'never') {
        nullable ||= node.nullable === true;
        return;
      }
      if (node.nullable && node.kind !== 'ref') {
        nullable = true;
        const { nullable: _, ...rest } = node;
        variants.push(rest);
      } else {
        variants.push(node);
      }
    });
    const discriminator = this.discriminator(schema, variants, at);
    let result: TypeNode;
    if (variants.length === 0) result = { kind: 'never' };
    else if (variants.length === 1 && !discriminator) result = { ...variants[0]! };
    else if (variants.every((v) => v.kind === 'enum' && !v.opaque)) {
      // `oneOf: [{ const: a }, { const: b }]` is the idiom for an enum with documented values.
      const values = new Map<string, EnumValue>();
      for (const v of variants) {
        if (v.kind !== 'enum') continue;
        for (const value of v.values) {
          const description = value.description ?? v.description ?? v.title;
          const entry = { ...value, ...(description !== undefined && { description }) };
          values.set(canonicalJson(value.value), v.deprecated ? { ...entry, deprecated: true } : entry);
        }
      }
      result = { kind: 'enum', values: [...values.values()] };
    } else {
      result = { kind: 'union', mode: keyword === 'oneOf' ? 'one' : 'any', variants };
      if (discriminator) result.discriminator = discriminator;
    }
    if (nullable) result.nullable = true;
    return result;
  }

  private discriminator(schema: JsonObject, variants: TypeNode[], at: Position): Discriminator | undefined {
    const property = getString(get(schema, 'discriminator'), 'propertyName');
    if (property === undefined) return undefined;
    const mapping = new Map<string, string>();
    for (const [value, target] of entries(get(get(schema, 'discriminator'), 'mapping'))) {
      if (typeof target !== 'string') continue;
      const resolved = /[#/.]/.test(target) ? this.documents.resolve(at.uri, target) : undefined;
      mapping.set(value, resolved ? this.register(resolved.value, resolved) : target);
    }
    // Without an explicit entry the schema name itself is the value on the wire, so renaming it matters.
    const mapped = new Set(mapping.values());
    for (const variant of variants) {
      if (variant.kind === 'ref' && !mapped.has(variant.name)) mapping.set(variant.name, variant.name);
    }
    return { property, mapping: [...mapping].map(([value, type]) => ({ value, type })) };
  }

  // --- Plain keywords ---------------------------------------------------------------------------------------

  /** Everything the schema says about itself, leaving references and composition aside. */
  private ownKeywords(schema: JsonObject, at: Position): TypeNode | undefined {
    const declared = get(schema, 'type');
    const types = this.declaredTypes(declared, at);
    const has = (keywords: string[]): boolean => keywords.some((k) => get(schema, k) !== undefined);
    const literals = this.literals(schema);
    if (literals) return this.enumeration(schema, literals, types);

    if (types.length === 0) {
      if (declared !== undefined) return undefined;
      // Without `type` these keywords apply only to values of the matching kind. Authors practically always
      // mean that kind, so it is inferred instead of ending up with "anything".
      if (has(OBJECT_KEYWORDS)) types.push('object');
      else if (has(ARRAY_KEYWORDS)) types.push('array');
      else if (has(STRING_KEYWORDS)) types.push('string');
      else if (has(NUMBER_KEYWORDS)) types.push('number');
      else {
        const format = getString(schema, 'format');
        return format === undefined
          ? undefined
          : { kind: 'any', opaque: [{ name: 'format', value: format }] };
      }
    }
    const nullable = types.includes('null');
    const variants = types.filter((t) => t !== 'null').map((t) => this.typed(schema, t, at));
    let node: TypeNode;
    if (variants.length === 0) node = { kind: 'never' };
    else if (variants.length === 1) node = variants[0]!;
    else node = { kind: 'union', mode: 'any', variants };
    if (nullable) node.nullable = true;
    return node;
  }

  private declaredTypes(declared: unknown, at: Position): string[] {
    const names = typeof declared === 'string' ? [declared] : Array.isArray(declared) ? [...declared] : [];
    const valid = names.filter((t): t is string => typeof t === 'string' && TYPE_NAMES.has(t));
    if (declared !== undefined && (valid.length !== names.length || names.length === 0)) {
      this.problem('invalid-type', `Unknown type ${JSON.stringify(declared)}.`, at);
    }
    // `["integer", "number"]` accepts exactly what `number` accepts.
    const unique = [...new Set(valid)];
    return unique.includes('number') ? unique.filter((t) => t !== 'integer') : unique;
  }

  private literals(schema: JsonObject): JsonValue[] | undefined {
    const constant = get(schema, 'const');
    if (constant !== undefined) return [constant as JsonValue];
    const values = get(schema, 'enum');
    return Array.isArray(values) ? (values as JsonValue[]) : undefined;
  }

  private enumeration(schema: JsonObject, literals: JsonValue[], types: string[]): TypeNode {
    const accepts = (value: JsonValue): boolean =>
      types.length === 0 || types.some((t) => literalHasType(value, t));
    const values: EnumValue[] = [];
    for (const value of literals) {
      if (value === null || !accepts(value) || values.some((v) => jsonEquals(v.value, value))) continue;
      values.push({ value });
    }
    const node: TypeNode = values.length === 0 ? { kind: 'never' } : { kind: 'enum', values };
    if (literals.includes(null) && accepts(null)) node.nullable = true;
    const leftovers = [...STRING_KEYWORDS, ...NUMBER_KEYWORDS].filter((k) => get(schema, k) !== undefined);
    if (leftovers.length > 0) {
      node.opaque = leftovers.map((name) => ({ name, value: get(schema, name) as JsonValue }));
    }
    return node;
  }

  private typed(schema: JsonObject, type: string, at: Position): TypeNode {
    switch (type) {
      case 'object':
        return this.object(schema, at);
      case 'array':
        return this.array(schema, at);
      case 'boolean':
        return { kind: 'scalar', scalar: 'boolean' };
      case 'file':
        return { kind: 'scalar', scalar: 'bytes' };
      default:
        return this.scalar(schema, type as ScalarName);
    }
  }

  private scalar(schema: JsonObject, scalar: ScalarName): TypeNode {
    const node: ScalarType = { kind: 'scalar', scalar };
    const format = getString(schema, 'format');
    if (format !== undefined) node.format = format;
    if (scalar === 'string') {
      const minLength = count(schema, 'minLength');
      if (minLength) node.minLength = minLength;
      const maxLength = count(schema, 'maxLength');
      if (maxLength !== undefined) node.maxLength = maxLength;
      const pattern = getString(schema, 'pattern');
      if (pattern !== undefined) node.pattern = pattern;
      const opaque = OPAQUE_KEYWORDS.string
        .filter((k) => get(schema, k) !== undefined)
        .map((name) => ({ name, value: get(schema, name) as JsonValue }));
      if (opaque.length > 0) node.opaque = opaque;
      return node;
    }
    const minimum = readBound(schema, 'minimum', 'exclusiveMinimum', scalar === 'integer' ? 1 : 0);
    if (minimum) node.minimum = minimum;
    const maximum = readBound(schema, 'maximum', 'exclusiveMaximum', scalar === 'integer' ? -1 : 0);
    if (maximum) node.maximum = maximum;
    const multipleOf = get(schema, 'multipleOf');
    if (typeof multipleOf === 'number' && multipleOf > 0) node.multipleOf = multipleOf;
    return node;
  }

  private array(schema: JsonObject, at: Position): TypeNode {
    const items = get(schema, 'items');
    const positional = Array.isArray(items) ? items : get(schema, 'prefixItems');
    const rest = Array.isArray(items) ? get(schema, 'additionalItems') : items;
    const restKeyword = Array.isArray(items) ? 'additionalItems' : 'items';
    const node: TypeNode = {
      kind: 'array',
      items: this.node(rest, { uri: at.uri, pointer: pointer(at.pointer, restKeyword) }),
    };
    if (Array.isArray(positional) && positional.length > 0) {
      const keyword = Array.isArray(items) ? 'items' : 'prefixItems';
      node.prefix = positional.map((item, i) =>
        this.node(item, { uri: at.uri, pointer: pointer(at.pointer, keyword, i) }),
      );
    }
    const minItems = count(schema, 'minItems');
    if (minItems) node.minItems = minItems;
    const maxItems = count(schema, 'maxItems');
    if (maxItems !== undefined) node.maxItems = maxItems;
    if (get(schema, 'uniqueItems') === true) node.uniqueItems = true;
    const opaque = this.opaque(schema, OPAQUE_KEYWORDS.array, at);
    if (opaque) node.opaque = opaque;
    return node;
  }

  private object(schema: JsonObject, at: Position): TypeNode {
    const required = new Set(list(get(schema, 'required')).filter((r): r is string => typeof r === 'string'));
    const properties: Property[] = entries(get(schema, 'properties')).map(([name, value]) => {
      const position = { uri: at.uri, pointer: pointer(at.pointer, 'properties', name) };
      const property: Property = {
        name,
        type: this.node(value, position),
        required: required.has(name),
        source: `${position.uri}#${position.pointer}`,
      };
      required.delete(name);
      if (get(value, 'deprecated') === true || get(value, 'x-deprecated') === true)
        property.deprecated = true;
      if (get(value, 'readOnly') === true) property.access = 'read';
      else if (get(value, 'writeOnly') === true) property.access = 'write';
      return property;
    });
    // `required` may name properties that are declared elsewhere, typically in another `allOf` member.
    for (const name of required) {
      properties.push({
        name,
        type: { kind: 'any' },
        required: true,
        source: `${at.uri}#${pointer(at.pointer, 'required')}`,
      });
    }
    const additional = get(schema, 'additionalProperties');
    const node: ObjectType = {
      kind: 'object',
      properties,
      additional:
        additional === undefined || typeof additional === 'boolean'
          ? additional !== false
          : openWhenAny(
              this.node(additional, { uri: at.uri, pointer: pointer(at.pointer, 'additionalProperties') }),
            ),
    };
    const names = get(schema, 'propertyNames');
    if (names !== undefined) {
      node.keys = this.node(names, { uri: at.uri, pointer: pointer(at.pointer, 'propertyNames') });
    }
    const minProperties = count(schema, 'minProperties');
    if (minProperties) node.minProperties = minProperties;
    const maxProperties = count(schema, 'maxProperties');
    if (maxProperties !== undefined) node.maxProperties = maxProperties;
    let opaque = this.opaque(schema, OPAQUE_KEYWORDS.object, at);
    // Inheritance-style discriminators sit on the base object rather than on a union.
    const discriminator = get(schema, 'discriminator');
    if (discriminator !== undefined && !get(schema, 'oneOf') && !get(schema, 'anyOf')) {
      opaque = mergeOpaque(opaque, [{ name: 'discriminator', value: discriminator as JsonValue }]);
    }
    if (opaque) node.opaque = opaque;
    return node;
  }

  /** Keeps uninterpreted keywords. References inside are expanded so that changes behind them are noticed. */
  private opaque(schema: JsonObject, keywords: string[], at: Position): Attribute[] | undefined {
    const found = keywords
      .filter((name) => get(schema, name) !== undefined)
      .map((name) => ({ name, value: this.expand(get(schema, name), at.uri, []) }));
    return found.length > 0 ? found : undefined;
  }

  private expand(value: unknown, uri: string, stack: string[]): JsonValue {
    if (Array.isArray(value)) return value.map((v) => this.expand(v, uri, stack));
    if (!isObject(value)) return (value ?? null) as JsonValue;
    const reference = getString(value, '$ref');
    if (reference !== undefined) {
      const target = this.documents.resolve(uri, reference);
      const key = target && `${target.uri}#${target.pointer}`;
      if (target && key && !stack.includes(key) && stack.length < 8) {
        return this.expand(target.value, target.uri, [...stack, key]);
      }
      return { $ref: reference };
    }
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => k !== 'description' && k !== 'title' && k !== 'example' && k !== 'examples')
        .map(([k, v]) => [k, this.expand(v, uri, stack)]),
    );
  }

  private annotate(node: TypeNode, schema: JsonObject, at: Position): TypeNode {
    const result: TypeNode = { ...node, source: `${at.uri}#${at.pointer}` };
    const title = getString(schema, 'title');
    if (title !== undefined) result.title = title;
    const description = getString(schema, 'description');
    if (description !== undefined) result.description = description;
    if (get(schema, 'deprecated') === true) result.deprecated = true;
    const defaultValue = get(schema, 'default');
    if (defaultValue !== undefined) result.default = defaultValue as JsonValue;
    if (get(schema, 'nullable') === true || get(schema, 'x-nullable') === true) result.nullable = true;
    return result;
  }

  private problem(code: string, message: string, at: Position): void {
    this.diagnostics.push({ severity: 'error', code, message, pointer: `${at.uri}#${at.pointer}` });
  }

  private note(code: string, message: string, at: Position): void {
    this.diagnostics.push({ severity: 'warning', code, message, pointer: `${at.uri}#${at.pointer}` });
  }
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function withOpaque(node: TypeNode, extra: Attribute[]): TypeNode {
  const opaque = mergeOpaque(node.opaque, extra);
  return opaque ? { ...node, opaque } : node;
}

function openWhenAny(node: TypeNode): boolean | TypeNode {
  if (node.kind === 'any' && !node.opaque) return true;
  return node.kind === 'never' && !node.nullable ? false : node;
}

function count(schema: JsonObject, keyword: string): number | undefined {
  const value = get(schema, keyword);
  return typeof value === 'number' && value >= 0 ? value : undefined;
}

/**
 * Reads a bound in either dialect: `exclusiveMinimum: true` next to `minimum` (draft 4, OpenAPI 3.0) or a
 * number of its own. For integers `> 5` is normalised to `>= 6`, so both spellings compare as equal.
 */
function readBound(
  schema: JsonObject,
  keyword: string,
  exclusiveKeyword: string,
  step: number,
): Bound | undefined {
  const value = get(schema, keyword);
  const exclusive = get(schema, exclusiveKeyword);
  const bounds: Bound[] = [];
  if (typeof value === 'number') bounds.push({ value, exclusive: exclusive === true });
  if (typeof exclusive === 'number') bounds.push({ value: exclusive, exclusive: true });
  const normalised = bounds.map((b) =>
    b.exclusive && step !== 0 && Number.isInteger(b.value) ? { value: b.value + step, exclusive: false } : b,
  );
  const sign = keyword === 'minimum' ? 1 : -1;
  return normalised.sort(
    (a, b) => (b.value - a.value) * sign || Number(b.exclusive) - Number(a.exclusive),
  )[0];
}

function literalHasType(value: JsonValue, type: string): boolean {
  switch (type) {
    case 'null':
      return value === null;
    case 'array':
      return Array.isArray(value);
    case 'object':
      return isObject(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    default:
      return typeof value === type;
  }
}
