import {
  type ArrayType,
  type Attribute,
  type Bound,
  canonicalJson,
  type EnumType,
  jsonEquals,
  type ObjectType,
  type Property,
  type ScalarType,
  type TypeNode,
  valueMatchesScalar,
} from '@apicompare/core';

/**
 * Computes the intersection of two inline types, which is what `allOf` means. Returns `undefined` when the
 * result cannot be expressed as a single node; the caller then keeps the members side by side.
 */
export function intersect(a: TypeNode, b: TypeNode): TypeNode | undefined {
  if (a.kind === 'any') return withOpaque(b, a);
  if (b.kind === 'any') return withOpaque(a, b);
  if (a.kind === 'never' || b.kind === 'never') {
    const [never, other] = a.kind === 'never' ? [a, b] : [b, a];
    // Only `null` can be left. Whether the other side accepts it is decided inside the types it refers to.
    if (never.nullable && !other.nullable && ['ref', 'union', 'intersection'].includes(other.kind))
      return undefined;
    return nullability({ kind: 'never' }, a, b);
  }
  let merged: TypeNode | undefined;
  if (a.kind === 'object' && b.kind === 'object') merged = intersectObjects(a, b);
  else if (a.kind === 'scalar' && b.kind === 'scalar') merged = intersectScalars(a, b);
  else if (a.kind === 'array' && b.kind === 'array') merged = intersectArrays(a, b);
  else if (a.kind === 'enum' && b.kind === 'enum') merged = intersectEnums(a, b);
  else if (a.kind === 'enum' && b.kind === 'scalar') merged = restrictEnum(a, b);
  else if (a.kind === 'scalar' && b.kind === 'enum') merged = restrictEnum(b, a);
  if (!merged) return undefined;
  const opaque = mergeOpaque(mergeOpaque(merged.opaque, a.opaque), b.opaque);
  if (opaque) merged.opaque = opaque;
  return nullability(merged, a, b);
}

function nullability<T extends TypeNode>(node: T, a: TypeNode, b: TypeNode): T {
  if (a.nullable && b.nullable) node.nullable = true;
  else delete node.nullable;
  return node;
}

function withOpaque(node: TypeNode, extra: TypeNode): TypeNode {
  const opaque = mergeOpaque(node.opaque, extra.opaque);
  return opaque ? { ...node, opaque } : node;
}

export function mergeOpaque(a: Attribute[] | undefined, b: Attribute[] | undefined): Attribute[] | undefined {
  if (!a || !b) return a ?? b;
  const result = [...a];
  for (const item of b) {
    const same = result.findIndex((r) => r.name === item.name);
    if (same === -1) result.push(item);
    else if (!jsonEquals(result[same]!.value, item.value)) {
      // Both apply. Order them so that the result does not depend on the order of the `allOf` members.
      const pair = [result[same]!.value, item.value].sort((x, y) =>
        canonicalJson(x) < canonicalJson(y) ? -1 : 1,
      );
      result[same] = { name: item.name, value: { allOf: pair } };
    }
  }
  return result;
}

const max = (a?: number, b?: number): number | undefined =>
  a === undefined ? b : b === undefined ? a : Math.max(a, b);
const min = (a?: number, b?: number): number | undefined =>
  a === undefined ? b : b === undefined ? a : Math.min(a, b);

function tightestBound(a: Bound | undefined, b: Bound | undefined, sign: 1 | -1): Bound | undefined {
  if (!a || !b) return a ?? b;
  if (a.value === b.value) return { value: a.value, exclusive: a.exclusive || b.exclusive };
  return a.value * sign > b.value * sign ? a : b;
}

function assign<T extends object>(target: T, values: Partial<T>): T {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete target[key as keyof T];
    else target[key as keyof T] = value as T[keyof T];
  }
  return target;
}

function intersectScalars(a: ScalarType, b: ScalarType): TypeNode | undefined {
  const numeric = (s: ScalarType): boolean => s.scalar === 'integer' || s.scalar === 'number';
  if (a.scalar !== b.scalar && !(numeric(a) && numeric(b))) return undefined;
  const opaque: Attribute[] = [];
  const both = <T extends string | number>(
    name: string,
    x: T | undefined,
    y: T | undefined,
  ): T | undefined => {
    if (x === undefined || y === undefined || x === y) return x ?? y;
    opaque.push({ name, value: [x, y].sort() });
    return x < y ? x : y;
  };
  const merged = assign<ScalarType>(
    { kind: 'scalar', scalar: a.scalar === 'integer' || b.scalar === 'integer' ? 'integer' : a.scalar },
    {
      format: both('format', a.format, b.format),
      pattern: both('pattern', a.pattern, b.pattern),
      multipleOf: both('multipleOf', a.multipleOf, b.multipleOf),
      minLength: max(a.minLength, b.minLength),
      maxLength: min(a.maxLength, b.maxLength),
      minimum: tightestBound(a.minimum, b.minimum, 1),
      maximum: tightestBound(a.maximum, b.maximum, -1),
    },
  );
  if (opaque.length > 0) merged.opaque = opaque;
  return merged;
}

function intersectEnums(a: EnumType, b: EnumType): TypeNode {
  return { kind: 'enum', values: a.values.filter((v) => b.values.some((o) => jsonEquals(o.value, v.value))) };
}

function restrictEnum(enumeration: EnumType, scalar: ScalarType): TypeNode {
  if (scalar.pattern !== undefined) {
    const { pattern, ...rest } = scalar;
    const merged = restrictEnum(enumeration, rest);
    merged.opaque = [{ name: 'pattern', value: pattern }];
    return merged;
  }
  return { kind: 'enum', values: enumeration.values.filter((v) => valueMatchesScalar(v.value, scalar)) };
}

function intersectArrays(a: ArrayType, b: ArrayType): TypeNode | undefined {
  if (a.prefix || b.prefix) return undefined;
  const items = intersect(a.items, b.items);
  if (!items) return undefined;
  return assign<ArrayType>(
    { kind: 'array', items },
    {
      minItems: max(a.minItems, b.minItems),
      maxItems: min(a.maxItems, b.maxItems),
      uniqueItems: a.uniqueItems || b.uniqueItems || undefined,
    },
  );
}

function intersectObjects(a: ObjectType, b: ObjectType): TypeNode | undefined {
  const properties: Property[] = [];
  const others = new Map(b.properties.map((p) => [p.name, p]));
  for (const property of a.properties) {
    const other = others.get(property.name);
    if (!other) {
      properties.push(property);
      continue;
    }
    others.delete(property.name);
    const merged = intersectProperties(property, other);
    if (!merged) return undefined;
    properties.push(merged);
  }
  properties.push(...others.values());

  const composedOf = [...new Set([...(a.composedOf ?? []), ...(b.composedOf ?? [])])];
  const additional = intersectAdditional(a.additional, b.additional);
  if (additional === undefined) return undefined;
  const keys = a.keys && b.keys ? intersect(a.keys, b.keys) : (a.keys ?? b.keys);
  return assign<ObjectType>(
    { kind: 'object', properties, additional },
    {
      keys,
      composedOf: composedOf.length > 0 ? composedOf : undefined,
      minProperties: max(a.minProperties, b.minProperties),
      maxProperties: min(a.maxProperties, b.maxProperties),
    },
  );
}

function intersectProperties(a: Property, b: Property): Property | undefined {
  const type = jsonEquals(a.type, b.type) ? a.type : intersect(a.type, b.type);
  if (!type) return undefined;
  const merged: Property = {
    ...(b.type.kind === 'any' ? a : b),
    type: annotate(type, a.type, b.type),
    required: a.required || b.required,
    deprecated: a.deprecated || b.deprecated || false,
  };
  const access = a.access ?? b.access;
  if (access) merged.access = access;
  // Attribute the property to a base schema only if that base alone determines it.
  const sole = a.declaredIn !== undefined && a.declaredIn === b.declaredIn;
  if (!sole) delete merged.declaredIn;
  return merged;
}

/** Merging creates a new node, so carry the documentation and default over from whichever side has them. */
function annotate(node: TypeNode, ...sources: TypeNode[]): TypeNode {
  const result = { ...node };
  for (const source of sources) {
    result.default ??= source.default;
    result.description ??= source.description;
    result.source ??= source.source;
  }
  return assign(result, {
    default: result.default,
    description: result.description,
    source: result.source,
  });
}

function intersectAdditional(
  a: ObjectType['additional'],
  b: ObjectType['additional'],
): ObjectType['additional'] | undefined {
  if (a === false || b === false) return false;
  if (a === true) return b;
  if (b === true) return a;
  return intersect(a, b);
}
