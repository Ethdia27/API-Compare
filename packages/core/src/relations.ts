import type { DocumentIndex } from './document-index.js';
import type { ArrayType, Bound, EnumType, JsonValue, ObjectType, ScalarType, TypeNode } from './ir.js';
import { jsonEquals } from './util.js';

/**
 * How the value set of a new type relates to the value set of the old one. `clarified` means the declared
 * information changed but the accepted values did not (for example `integer` gaining `format: int64`).
 */
export type TypeRelation = 'equal' | 'clarified' | 'widened' | 'narrowed' | 'incompatible';

/** Formats whose values are a strict subset of another format's values. */
const FORMAT_SUBSETS: Record<string, readonly string[]> = {
  int8: ['int16', 'int32', 'int64'],
  int16: ['int32', 'int64'],
  int32: ['int64'],
  uint8: ['uint16', 'uint32', 'uint64', 'int16', 'int32', 'int64'],
  uint16: ['uint32', 'uint64', 'int32', 'int64'],
  uint32: ['uint64', 'int64'],
  float: ['double'],
  uri: ['uri-reference', 'iri', 'iri-reference'],
  iri: ['iri-reference'],
  email: ['idn-email'],
  hostname: ['idn-hostname'],
};

/** Formats that restate what the bare type already means, so adding or removing them changes nothing. */
const REDUNDANT_FORMATS: Record<string, readonly string[]> = {
  integer: ['int64'],
  number: ['double'],
};

export function relateFormats(
  scalar: string,
  before: string | undefined,
  after: string | undefined,
): TypeRelation {
  if (before === after) return 'equal';
  const redundant = REDUNDANT_FORMATS[scalar] ?? [];
  const from = before && redundant.includes(before) ? undefined : before;
  const to = after && redundant.includes(after) ? undefined : after;
  if (from === to) return 'clarified';
  if (from === undefined) return 'narrowed';
  if (to === undefined) return 'widened';
  if (Object.hasOwn(FORMAT_SUBSETS, from) && FORMAT_SUBSETS[from]!.includes(to)) return 'widened';
  if (Object.hasOwn(FORMAT_SUBSETS, to) && FORMAT_SUBSETS[to]!.includes(from)) return 'narrowed';
  return 'incompatible';
}

/** Relation between the primitive names only; formats and constraints are compared separately. */
export function relateScalars(before: ScalarType, after: ScalarType, textual: boolean): TypeRelation {
  if (before.scalar === after.scalar && before.name === after.name) return 'equal';
  // Named scalars (GraphQL) are nominal: a variable declared as `Int` cannot be used where `Float` is expected.
  if (before.name !== undefined || after.name !== undefined) return 'incompatible';
  if (before.scalar === 'integer' && after.scalar === 'number') return 'widened';
  if (before.scalar === 'number' && after.scalar === 'integer') return 'narrowed';
  // Query strings, paths and headers carry text, so `?page=2` satisfies a string parameter just as well.
  if (textual && after.scalar === 'string') return 'widened';
  if (textual && before.scalar === 'string') return 'narrowed';
  return 'incompatible';
}

export type ConstraintRelation = 'equal' | 'tightened' | 'relaxed' | 'changed';

export function relateLowerBound(before: Bound | undefined, after: Bound | undefined): ConstraintRelation {
  if (!before && !after) return 'equal';
  if (!before) return 'tightened';
  if (!after) return 'relaxed';
  if (before.value === after.value) {
    if (before.exclusive === after.exclusive) return 'equal';
    return after.exclusive ? 'tightened' : 'relaxed';
  }
  return after.value > before.value ? 'tightened' : 'relaxed';
}

export function relateUpperBound(before: Bound | undefined, after: Bound | undefined): ConstraintRelation {
  const flip = (b: Bound | undefined): Bound | undefined => b && { value: -b.value, exclusive: b.exclusive };
  return relateLowerBound(flip(before), flip(after));
}

const inclusive = (value: number | undefined): Bound | undefined =>
  value === undefined ? undefined : { value, exclusive: false };

export function relateMinimum(before: number | undefined, after: number | undefined): ConstraintRelation {
  return relateLowerBound(inclusive(before), inclusive(after));
}

export function relateMaximum(before: number | undefined, after: number | undefined): ConstraintRelation {
  return relateUpperBound(inclusive(before), inclusive(after));
}

export function relateMultipleOf(before: number | undefined, after: number | undefined): ConstraintRelation {
  if (before === after) return 'equal';
  if (before === undefined) return 'tightened';
  if (after === undefined) return 'relaxed';
  if (isMultiple(before, after)) return 'relaxed';
  if (isMultiple(after, before)) return 'tightened';
  return 'changed';
}

function isMultiple(value: number, factor: number): boolean {
  if (factor === 0) return false;
  const quotient = value / factor;
  return Math.abs(quotient - Math.round(quotient)) < 1e-9 * Math.max(1, Math.abs(quotient));
}

/** Two different patterns cannot be ordered in general, so any edit is reported as `changed`. */
export function relatePattern(before: string | undefined, after: string | undefined): ConstraintRelation {
  if (before === after) return 'equal';
  if (before === undefined) return 'tightened';
  if (after === undefined) return 'relaxed';
  return 'changed';
}

/** Whether a literal satisfies a scalar type, including its constraints. */
export function valueMatchesScalar(value: JsonValue, scalar: ScalarType): boolean {
  switch (scalar.scalar) {
    case 'string':
    case 'bytes': {
      if (typeof value !== 'string') return false;
      const length = [...value].length;
      if (scalar.minLength !== undefined && length < scalar.minLength) return false;
      if (scalar.maxLength !== undefined && length > scalar.maxLength) return false;
      // A pattern or format is not evaluated here: regex dialects differ and formats are often advisory.
      return scalar.pattern === undefined;
    }
    case 'integer':
    case 'number': {
      if (typeof value !== 'number') return false;
      if (scalar.scalar === 'integer' && !Number.isInteger(value)) return false;
      const { minimum, maximum, multipleOf } = scalar;
      if (minimum && (minimum.exclusive ? value <= minimum.value : value < minimum.value)) return false;
      if (maximum && (maximum.exclusive ? value >= maximum.value : value > maximum.value)) return false;
      return multipleOf === undefined || isMultiple(value, multipleOf);
    }
    case 'boolean':
      return typeof value === 'boolean';
    case 'custom':
      return false;
  }
}

/** Scalar primitive a literal belongs to, ignoring constraints. */
export function literalScalar(value: JsonValue): string {
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
}

const noTighter = (relation: ConstraintRelation): boolean => relation === 'equal' || relation === 'relaxed';

/**
 * Conservative subset test: `true` only when every value of `sub` is certainly a value of `sup`. `false` means
 * "not proven". Recursive types are handled coinductively and the search is bounded.
 */
export class SubsetChecker {
  private budget = 0;

  constructor(
    private readonly subIndex: DocumentIndex,
    private readonly superIndex: DocumentIndex,
  ) {}

  isSubset(sub: TypeNode, sup: TypeNode): boolean {
    this.budget = 4000;
    return this.check(sub, sup, new Set());
  }

  private check(sub: TypeNode, sup: TypeNode, assumed: Set<string>): boolean {
    if (--this.budget < 0) return false;
    if (sub.kind === 'ref' && sup.kind === 'ref') {
      const key = `${sub.name}\u0000${sup.name}`;
      if (assumed.has(key)) return !sub.nullable || this.superIndex.acceptsNull(sup);
      assumed = new Set(assumed).add(key);
    }
    const a = this.subIndex.resolve(sub);
    const b = this.superIndex.resolve(sup);
    if (!a || !b) return false;
    if (b.node.kind === 'any') return !b.node.opaque;
    if (a.node.kind === 'any') return false;
    if (this.subIndex.acceptsNull(sub) && !this.superIndex.acceptsNull(sup)) return false;
    return this.structural(a.node, b.node, assumed);
  }

  private structural(a: TypeNode, b: TypeNode, assumed: Set<string>): boolean {
    if (b.opaque && !jsonEquals(a.opaque, b.opaque)) return false;
    if (a.kind === 'never') return true;
    if (a.kind === 'union') return a.variants.every((v) => this.check(v, b, assumed));
    if (b.kind === 'union') {
      if (b.variants.some((v) => this.check({ ...a, nullable: false }, v, assumed))) return true;
      return (
        a.kind === 'enum' &&
        a.values.every((value) =>
          b.variants.some((v) => this.check({ kind: 'enum', values: [value] }, v, assumed)),
        )
      );
    }
    if (b.kind === 'intersection') return b.members.every((m) => this.check(a, m, assumed));
    if (a.kind === 'intersection') return a.members.some((m) => this.check(m, b, assumed));
    if (a.kind === 'enum' && b.kind === 'enum') return enumSubset(a, b);
    if (a.kind === 'enum' && b.kind === 'scalar' && b.name === undefined)
      return a.values.every((v) => valueMatchesScalar(v.value, b));
    if (a.kind === 'scalar' && b.kind === 'scalar') return scalarSubset(a, b);
    if (a.kind === 'array' && b.kind === 'array') return this.arraySubset(a, b, assumed);
    if (a.kind === 'object' && b.kind === 'object') return this.objectSubset(a, b, assumed);
    return false;
  }

  private arraySubset(a: ArrayType, b: ArrayType, assumed: Set<string>): boolean {
    if (a.prefix || b.prefix) {
      const [pa, pb] = [a.prefix ?? [], b.prefix ?? []];
      if (pa.length !== pb.length || !pa.every((item, i) => this.check(item, pb[i]!, assumed))) return false;
    }
    return (
      noTighter(relateMinimum(a.minItems, b.minItems)) &&
      noTighter(relateMaximum(a.maxItems, b.maxItems)) &&
      (!b.uniqueItems || a.uniqueItems === true) &&
      (a.maxItems === 0 || this.check(a.items, b.items, assumed))
    );
  }

  private objectSubset(a: ObjectType, b: ObjectType, assumed: Set<string>): boolean {
    if (a.flavor !== b.flavor) return false;
    if (b.keys && !(a.keys && this.check(a.keys, b.keys, assumed))) return false;
    if (!noTighter(relateMinimum(a.minProperties, b.minProperties))) return false;
    if (!noTighter(relateMaximum(a.maxProperties, b.maxProperties))) return false;
    const mine = new Map(a.properties.map((p) => [p.name, p]));
    const theirs = new Map(b.properties.map((p) => [p.name, p]));
    for (const target of b.properties) {
      const source = mine.get(target.name);
      if (!source) {
        if (target.required || a.additional !== false) return false;
        continue;
      }
      if (target.required && !source.required) return false;
      if (source.tag !== target.tag || source.access !== target.access) return false;
      if (!this.check(source.type, target.type, assumed)) return false;
    }
    for (const source of a.properties) {
      if (theirs.has(source.name) || b.additional === true) continue;
      if (b.additional === false || !this.check(source.type, b.additional, assumed)) return false;
    }
    if (b.additional === true || a.additional === false) return true;
    if (a.additional === true || b.additional === false) return false;
    return this.check(a.additional, b.additional, assumed);
  }
}

function enumSubset(a: EnumType, b: EnumType): boolean {
  if (a.encoding !== b.encoding) return false;
  return a.values.every((v) =>
    b.values.some((other) => other.number === v.number && jsonEquals(other.value, v.value)),
  );
}

function scalarSubset(a: ScalarType, b: ScalarType): boolean {
  if (a.encoding !== b.encoding) return false;
  const relation = relateScalars(a, b, false);
  if (relation !== 'equal' && relation !== 'widened') return false;
  const format = relateFormats(a.scalar, a.format, b.format);
  if (relation === 'equal' && (format === 'narrowed' || format === 'incompatible')) return false;
  if (relation === 'widened' && b.format !== undefined && b.format !== 'double') return false;
  return (
    noTighter(relateMinimum(a.minLength, b.minLength)) &&
    noTighter(relateMaximum(a.maxLength, b.maxLength)) &&
    noTighter(relatePattern(a.pattern, b.pattern)) &&
    noTighter(relateLowerBound(a.minimum, b.minimum)) &&
    noTighter(relateUpperBound(a.maximum, b.maximum)) &&
    noTighter(relateMultipleOf(a.multipleOf, b.multipleOf))
  );
}
