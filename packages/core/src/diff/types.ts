import { typeLabel } from '../document-index.js';
import type {
  ArrayType,
  Bound,
  EnumType,
  EnumValue,
  JsonValue,
  ObjectType,
  Property,
  RefType,
  Reserved,
  ScalarType,
  TypeNode,
  UnionType,
} from '../ir.js';
import {
  type ConstraintRelation,
  literalScalar,
  relateFormats,
  relateLowerBound,
  relateMaximum,
  relateMinimum,
  relateMultipleOf,
  relatePattern,
  relateScalars,
  relateUpperBound,
  type TypeRelation,
  valueMatchesScalar,
} from '../relations.js';
import { canonicalJson, compareStrings, jsonEquals } from '../util.js';
import { type Cursor, type DiffContext, descend, typeLocation } from './context.js';
import { compareParameters } from './parameters.js';
import { nameSimilarity } from './similarity.js';

/** Protobuf scalars that share a wire encoding and can therefore be swapped without corrupting messages. */
const WIRE_GROUPS: readonly (readonly string[])[] = [
  ['int32', 'uint32', 'int64', 'uint64', 'bool', 'enum'],
  ['sint32', 'sint64'],
  ['fixed32', 'sfixed32'],
  ['fixed64', 'sfixed64'],
  ['string', 'bytes'],
];

interface CompareFlags {
  /** The caller has already dealt with nullability at this position. */
  skipNullability?: boolean;
}

/** Compares the types found at the same position of both documents and reports every difference. */
export function compareTypes(
  ctx: DiffContext,
  before: TypeNode,
  after: TypeNode,
  cursor: Cursor,
  flags: CompareFlags = {},
): void {
  if (before.kind === 'ref' && after.kind === 'ref') {
    compareReferences(ctx, before, after, cursor, flags);
    return;
  }
  // One side was extracted into, or inlined from, a shared schema. Only the content matters.
  compareResolved(ctx, before, after, cursor, flags);
}

function compareReferences(
  ctx: DiffContext,
  before: RefType,
  after: RefType,
  cursor: Cursor,
  flags: CompareFlags,
): void {
  if (!flags.skipNullability) compareReferenceNullability(ctx, before, after, cursor);
  compareAnnotations(ctx, before, after, cursor);
  if (before.name !== after.name) {
    const renamed = !ctx.new.types.has(before.name) && !ctx.old.types.has(after.name);
    if (renamed) {
      if (!ctx.renamedTypes.has(before.name)) ctx.renamedTypes.set(before.name, after.name);
    } else {
      ctx.emit('type.reference.changed', cursor, {
        before: before.name,
        after: after.name,
        details: { nominal: ctx.nominal },
        old: before,
        new: after,
      });
      // With nominal typing the new name alone breaks clients; listing every inner difference adds nothing.
      if (ctx.nominal) return;
    }
  }
  const pair = ctx.node({
    kind: 'type',
    oldName: before.name,
    newName: after.name,
    direction: cursor.direction,
  });
  ctx.link(cursor.node, pair);
}

/** Nullability added next to a reference, as opposed to inside the referenced type. */
function compareReferenceNullability(
  ctx: DiffContext,
  before: RefType,
  after: RefType,
  cursor: Cursor,
): void {
  const oldAccepts = ctx.old.acceptsNull(before);
  const newAccepts = ctx.new.acceptsNull(after);
  if (oldAccepts === newAccepts) return;
  const oldTarget = ctx.old.acceptsNull({ kind: 'ref', name: before.name });
  const newTarget = ctx.new.acceptsNull({ kind: 'ref', name: after.name });
  // When the referenced types themselves differ, the pair comparison reports it once for all users.
  if (oldTarget !== newTarget) return;
  emitNullability(ctx, before, after, newAccepts, cursor);
}

function emitNullability(
  ctx: DiffContext,
  before: TypeNode,
  after: TypeNode,
  nowNullable: boolean,
  cursor: Cursor,
): void {
  ctx.emit(nowNullable ? 'nullability.added' : 'nullability.removed', cursor, {
    before: typeLabel(before),
    after: typeLabel(after),
    old: before,
    new: after,
  });
}

/** Compares a named type pair taken from the queue. */
export function compareNamedTypes(ctx: DiffContext, node: number): void {
  const pair = ctx.nodes[node]!;
  if (pair.kind !== 'type') return;
  const before = ctx.old.types.get(pair.oldName);
  const after = ctx.new.types.get(pair.newName);
  if (!before || !after) return; // Dangling references are reported as diagnostics by the adapters.
  // A field that returns an interface can return any implementing type, so it is affected by changes to those.
  for (const name of ctx.old.implementers.get(pair.oldName) ?? []) {
    if (!ctx.new.implementers.get(pair.newName)?.includes(name)) continue;
    ctx.link(node, ctx.node({ kind: 'type', oldName: name, newName: name, direction: pair.direction }));
  }
  const renamed = ctx.renamedTypes.get(pair.oldName) === pair.newName;
  const same = pair.oldName === pair.newName;
  const owner = same || renamed ? pair.newName : `${pair.oldName} → ${pair.newName}`;
  compareTypes(ctx, before.type, after.type, {
    node,
    direction: pair.direction,
    location: typeLocation(owner),
    textual: false,
  });
}

function compareResolved(
  ctx: DiffContext,
  beforeNode: TypeNode,
  afterNode: TypeNode,
  cursor: Cursor,
  flags: CompareFlags,
): void {
  const oldResolved = ctx.old.resolve(beforeNode);
  const newResolved = ctx.new.resolve(afterNode);
  if (!oldResolved || !newResolved) {
    if (oldResolved || newResolved) emitTypeChange(ctx, beforeNode, afterNode, 'incompatible', cursor);
    return;
  }
  const before = oldResolved.node;
  const after = newResolved.node;
  compareAnnotations(ctx, annotated(beforeNode, before), annotated(afterNode, after), cursor);

  if (before.kind === 'any' || after.kind === 'any') {
    if (before.kind !== after.kind) {
      emitTypeChange(ctx, beforeNode, afterNode, before.kind === 'any' ? 'narrowed' : 'widened', cursor);
    } else {
      compareOpaque(ctx, before, after, cursor);
    }
    return;
  }

  if (!flags.skipNullability) {
    const wasNullable = ctx.old.acceptsNull(beforeNode);
    const isNullable = ctx.new.acceptsNull(afterNode);
    if (wasNullable !== isNullable) emitNullability(ctx, beforeNode, afterNode, isNullable, cursor);
  }

  if (before.kind === 'never' || after.kind === 'never') {
    if (before.kind !== after.kind) {
      emitTypeChange(ctx, beforeNode, afterNode, before.kind === 'never' ? 'widened' : 'narrowed', cursor);
    }
    return;
  }

  compareOpaque(ctx, before, after, cursor);

  if (before.kind === 'union' || after.kind === 'union') {
    compareUnions(ctx, before, after, cursor);
    return;
  }
  if (before.kind === 'intersection' || after.kind === 'intersection') {
    compareIntersections(ctx, before, after, cursor);
    return;
  }
  if (before.kind === 'scalar' && after.kind === 'scalar') compareScalars(ctx, before, after, cursor);
  else if (before.kind === 'enum' && after.kind === 'enum') compareEnums(ctx, before, after, cursor);
  else if (before.kind === 'array' && after.kind === 'array') compareArrays(ctx, before, after, cursor);
  else if (before.kind === 'object' && after.kind === 'object') compareObjects(ctx, before, after, cursor);
  else if (before.kind === 'scalar' && after.kind === 'enum')
    compareScalarWithEnum(ctx, before, after, true, cursor);
  else if (before.kind === 'enum' && after.kind === 'scalar')
    compareScalarWithEnum(ctx, after, before, false, cursor);
  else emitTypeChange(ctx, before, after, 'incompatible', cursor);
}

function emitTypeChange(
  ctx: DiffContext,
  before: TypeNode,
  after: TypeNode,
  relation: TypeRelation,
  cursor: Cursor,
  details: Record<string, JsonValue> = {},
): void {
  ctx.emit('type.changed', cursor, {
    before: typeLabel(before),
    after: typeLabel(after),
    details: { relation, ...details },
    old: before,
    new: after,
  });
}

/** Annotations at the usage site take precedence over those of the referenced type. */
function annotated(site: TypeNode, target: TypeNode): TypeNode {
  if (site === target) return site;
  const merged: TypeNode = { ...site };
  if (merged.default === undefined && target.default !== undefined) merged.default = target.default;
  if (merged.description === undefined && target.description !== undefined)
    merged.description = target.description;
  return merged;
}

function compareAnnotations(ctx: DiffContext, before: TypeNode, after: TypeNode, cursor: Cursor): void {
  if (!jsonEquals(before.default, after.default)) {
    ctx.emit('default.changed', cursor, {
      ...(before.default !== undefined && { before: before.default }),
      ...(after.default !== undefined && { after: after.default }),
      details: { hadDefault: before.default !== undefined, hasDefault: after.default !== undefined },
      old: before,
      new: after,
    });
  }
  if (ctx.options.includeDocumentation && before.description !== after.description) {
    ctx.emit('documentation.changed', cursor, {
      before: before.description ?? null,
      after: after.description ?? null,
      old: before,
      new: after,
    });
  }
}

function compareOpaque(ctx: DiffContext, before: TypeNode, after: TypeNode, cursor: Cursor): void {
  const oldValues = new Map((before.opaque ?? []).map((a) => [a.name, a.value]));
  const newValues = new Map((after.opaque ?? []).map((a) => [a.name, a.value]));
  for (const keyword of [...new Set([...oldValues.keys(), ...newValues.keys()])].sort(compareStrings)) {
    const from = oldValues.get(keyword);
    const to = newValues.get(keyword);
    if (jsonEquals(from, to)) continue;
    ctx.emit('constraint.opaque.changed', cursor, {
      before: from ?? null,
      after: to ?? null,
      details: { keyword, added: from === undefined, removed: to === undefined },
      old: before,
      new: after,
    });
  }
}

// --- Scalars and enums -------------------------------------------------------------------------------------

function compareScalars(ctx: DiffContext, before: ScalarType, after: ScalarType, cursor: Cursor): void {
  if (before.encoding !== after.encoding && before.encoding && after.encoding) {
    emitEncodingChange(ctx, before, after, before.encoding, after.encoding, cursor);
    return;
  }
  const relation = relateScalars(before, after, cursor.textual);
  if (relation !== 'equal') {
    // A format on the new number type can still exclude old integers, but the primitive change dominates.
    emitTypeChange(ctx, before, after, relation, cursor);
    if (relation === 'incompatible') return;
  } else if (before.format !== after.format) {
    ctx.emit('type.format.changed', cursor, {
      before: before.format ?? null,
      after: after.format ?? null,
      details: { relation: relateFormats(before.scalar, before.format, after.format), type: before.scalar },
      old: before,
      new: after,
    });
  }
  const report = constraintReporter(ctx, before, after, cursor);
  report('minLength', relateMinimum(before.minLength, after.minLength), before.minLength, after.minLength);
  report('maxLength', relateMaximum(before.maxLength, after.maxLength), before.maxLength, after.maxLength);
  report('pattern', relatePattern(before.pattern, after.pattern), before.pattern, after.pattern);
  report(
    'minimum',
    relateLowerBound(before.minimum, after.minimum),
    bound(before.minimum),
    bound(after.minimum),
  );
  report(
    'maximum',
    relateUpperBound(before.maximum, after.maximum),
    bound(before.maximum),
    bound(after.maximum),
  );
  report(
    'multipleOf',
    relateMultipleOf(before.multipleOf, after.multipleOf),
    before.multipleOf,
    after.multipleOf,
  );
}

function bound(value: Bound | undefined): JsonValue | undefined {
  if (!value) return undefined;
  return value.exclusive ? { exclusive: value.value } : value.value;
}

function constraintReporter(ctx: DiffContext, before: TypeNode, after: TypeNode, cursor: Cursor) {
  return (
    keyword: string,
    relation: ConstraintRelation,
    from: JsonValue | undefined,
    to: JsonValue | undefined,
  ): void => {
    if (relation === 'equal') return;
    ctx.emit(`constraint.${relation}`, cursor, {
      before: from ?? null,
      after: to ?? null,
      details: { keyword },
      old: before,
      new: after,
    });
  };
}

function emitEncodingChange(
  ctx: DiffContext,
  before: TypeNode,
  after: TypeNode,
  from: string,
  to: string,
  cursor: Cursor,
): void {
  ctx.emit('type.encoding.changed', cursor, {
    before: typeLabel(before),
    after: typeLabel(after),
    details: {
      from,
      to,
      wireCompatible: WIRE_GROUPS.some((group) => group.includes(from) && group.includes(to)),
    },
    old: before,
    new: after,
  });
}

function compareScalarWithEnum(
  ctx: DiffContext,
  scalar: ScalarType,
  enumeration: EnumType,
  becameEnum: boolean,
  cursor: Cursor,
): void {
  const [before, after] = becameEnum ? [scalar, enumeration] : [enumeration, scalar];
  if (scalar.encoding && enumeration.encoding) {
    const [from, to] = becameEnum
      ? [scalar.encoding, enumeration.encoding]
      : [enumeration.encoding, scalar.encoding];
    emitEncodingChange(ctx, before, after, from, to, cursor);
    return;
  }
  const covered = enumeration.values.every(
    (v) =>
      valueMatchesScalar(v.value, scalar) ||
      (cursor.textual && scalar.scalar === 'string' && typeof v.value !== 'object'),
  );
  // Named scalars (GraphQL) are nominal: a variable declared as the enum cannot be used where `String` is expected.
  const comparable = covered && scalar.name === undefined;
  const relation = comparable ? (becameEnum ? 'narrowed' : 'widened') : 'incompatible';
  emitTypeChange(ctx, before, after, relation, cursor);
}

function compareEnums(ctx: DiffContext, before: EnumType, after: EnumType, cursor: Cursor): void {
  const numbered = before.values.some((v) => v.number !== undefined);
  const name = (v: EnumValue): string => canonicalJson(v.value);
  // Protobuf allows several names for one number, so the exact pair has to be tried before the number alone.
  const { pairs, removed, added } = numbered
    ? pairUp(before.values, after.values, [(v) => `${v.number}:${name(v)}`, (v) => String(v.number), name])
    : pairUp(before.values, after.values, [name]);

  for (const [from, to] of pairs) {
    if (from.number !== to.number) {
      ctx.emit('enum.value.renumbered', cursor, {
        before: from.number ?? null,
        after: to.number ?? null,
        details: { value: from.value },
        old: before,
        new: after,
      });
    } else if (name(from) !== name(to)) {
      ctx.emit('enum.value.renamed', cursor, {
        before: from.value,
        after: to.value,
        details: { number: from.number ?? null },
        old: before,
        new: after,
      });
    }
    if (to.deprecated && !from.deprecated) {
      ctx.emit('enum.value.deprecated', cursor, { after: to.value, old: before, new: after });
    }
  }
  for (const value of removed) {
    ctx.emit('enum.value.removed', cursor, {
      before: value.value,
      details: {
        deprecated: value.deprecated === true,
        ...(numbered && { reserved: isReserved(after.reserved, String(value.value), value.number) }),
      },
      old: before,
      new: after,
    });
  }
  for (const value of added) {
    ctx.emit('enum.value.added', cursor, { after: value.value, old: before, new: after });
  }
}

/** One-to-one matching that tries each identity in turn on whatever the previous ones left over. */
function pairUp<T>(
  before: readonly T[],
  after: readonly T[],
  identities: ((item: T) => string)[],
): { pairs: [T, T][]; removed: T[]; added: T[] } {
  const matches = new Map<T, T>();
  const taken = new Set<T>();
  for (const identify of identities) {
    const available = new Map<string, T>();
    for (const item of after) if (!taken.has(item)) available.set(identify(item), item);
    for (const item of before) {
      if (matches.has(item)) continue;
      const match = available.get(identify(item));
      if (!match || taken.has(match)) continue;
      matches.set(item, match);
      taken.add(match);
    }
  }
  return {
    pairs: before.filter((item) => matches.has(item)).map((item) => [item, matches.get(item)!]),
    removed: before.filter((item) => !matches.has(item)),
    added: after.filter((item) => !taken.has(item)),
  };
}

export function isReserved(reserved: Reserved | undefined, name: string, tag: number | undefined): boolean {
  if (!reserved || tag === undefined) return false;
  const numberReserved = reserved.ranges.some(([from, to]) => tag >= from && tag <= to);
  return numberReserved || reserved.names.includes(name);
}

// --- Arrays and objects ------------------------------------------------------------------------------------

function compareArrays(ctx: DiffContext, before: ArrayType, after: ArrayType, cursor: Cursor): void {
  const report = constraintReporter(ctx, before, after, cursor);
  report('minItems', relateMinimum(before.minItems, after.minItems), before.minItems, after.minItems);
  report('maxItems', relateMaximum(before.maxItems, after.maxItems), before.maxItems, after.maxItems);
  if (Boolean(before.uniqueItems) !== Boolean(after.uniqueItems)) {
    report('uniqueItems', after.uniqueItems ? 'tightened' : 'relaxed', before.uniqueItems, after.uniqueItems);
  }
  const oldPrefix = before.prefix ?? [];
  const newPrefix = after.prefix ?? [];
  // A position present on one side only is governed by `items` on the other.
  for (let i = 0; i < Math.max(oldPrefix.length, newPrefix.length); i++) {
    compareTypes(ctx, oldPrefix[i] ?? before.items, newPrefix[i] ?? after.items, descend(cursor, `[${i}]`));
  }
  compareTypes(ctx, before.items, after.items, descend(cursor, '[]'));
}

function compareObjects(ctx: DiffContext, before: ObjectType, after: ObjectType, cursor: Cursor): void {
  if (before.flavor !== after.flavor) {
    ctx.emit('type.flavor.changed', cursor, {
      before: before.flavor ?? null,
      after: after.flavor ?? null,
      old: before,
      new: after,
    });
  }
  compareInterfaces(ctx, before, after, cursor);
  compareProperties(ctx, before, after, cursor);
  compareAdditional(ctx, before, after, cursor);
  if (before.keys || after.keys) {
    compareTypes(
      ctx,
      before.keys ?? { kind: 'any' },
      after.keys ?? { kind: 'any' },
      descend(cursor, '{key}'),
    );
  }
  const report = constraintReporter(ctx, before, after, cursor);
  report(
    'minProperties',
    relateMinimum(before.minProperties, after.minProperties),
    before.minProperties,
    after.minProperties,
  );
  report(
    'maxProperties',
    relateMaximum(before.maxProperties, after.maxProperties),
    before.maxProperties,
    after.maxProperties,
  );
}

function compareInterfaces(ctx: DiffContext, before: ObjectType, after: ObjectType, cursor: Cursor): void {
  const oldNames = new Set(before.implements ?? []);
  const newNames = new Set(after.implements ?? []);
  for (const name of oldNames) {
    if (!newNames.has(name))
      ctx.emit('type.interface.removed', cursor, { before: name, old: before, new: after });
  }
  for (const name of newNames) {
    if (!oldNames.has(name))
      ctx.emit('type.interface.added', cursor, { after: name, old: before, new: after });
  }
}

function compareAdditional(ctx: DiffContext, before: ObjectType, after: ObjectType, cursor: Cursor): void {
  const [from, to] = [before.additional, after.additional];
  if (typeof from === 'object' && typeof to === 'object') {
    compareTypes(ctx, from, to, descend(cursor, '{*}'));
    return;
  }
  if (from === to) return;
  // Order by permissiveness: rejected < constrained < anything.
  const rank = (value: ObjectType['additional']): number => (value === false ? 0 : value === true ? 2 : 1);
  const describe = (value: ObjectType['additional']): JsonValue =>
    typeof value === 'object' ? typeLabel(value) : value;
  ctx.emit(rank(to) < rank(from) ? 'object.additional.restricted' : 'object.additional.allowed', cursor, {
    before: describe(from),
    after: describe(to),
    old: before,
    new: after,
  });
}

/** Whether a property exists at all for the given direction. */
function isVisible(property: Property, cursor: Cursor): boolean {
  return cursor.direction === 'input' ? property.access !== 'read' : property.access !== 'write';
}

function compareProperties(ctx: DiffContext, before: ObjectType, after: ObjectType, cursor: Cursor): void {
  const tagged = before.properties.some((p) => p.tag !== undefined);
  const { pairs, removed, added } = pairUp(
    before.properties,
    after.properties,
    tagged ? [(p) => `#${p.tag}`, (p) => p.name] : [(p) => p.name],
  );

  for (const [from, to] of pairs) {
    const at = propertyCursor(ctx, cursor, from, before, after);
    if (from.tag !== to.tag) {
      ctx.emit('property.tag.changed', at, {
        before: from.tag ?? null,
        after: to.tag ?? null,
        details: { property: from.name },
        old: from,
        new: to,
      });
    }
    compareProperty(ctx, from, to, at);
  }
  for (const property of removed) {
    if (!isVisible(property, cursor)) continue;
    const at = propertyCursor(ctx, cursor, property, before, after);
    emitPropertyRemoved(ctx, property, after, added, at);
    // Values under this name are now governed by the schema for additional properties.
    if (typeof after.additional === 'object') compareTypes(ctx, property.type, after.additional, at);
  }
  for (const property of added) {
    if (!isVisible(property, cursor)) continue;
    const at = propertyCursor(ctx, cursor, property, before, after);
    if (typeof before.additional === 'object') compareTypes(ctx, before.additional, property.type, at);
    ctx.emit('property.added', at, {
      after: typeLabel(property.type),
      details: {
        property: property.name,
        required: property.required,
        hasDefault: property.type.default !== undefined,
        /** The old schema ruled out properties it does not list. */
        ...(before.additional === false && { excludedBefore: true }),
        ...(property.tag !== undefined && {
          tag: property.tag,
          reusesReserved: isReserved(before.reserved, property.name, property.tag),
        }),
      },
      new: property,
    });
  }
}

/**
 * Reports a property under the composed schema that declares it, so that a change to a shared base appears once
 * instead of once per derived type. Only valid while both versions still compose that schema.
 */
function propertyCursor(
  ctx: DiffContext,
  cursor: Cursor,
  property: Property,
  before: ObjectType,
  after: ObjectType,
): Cursor {
  const base = property.declaredIn;
  const shared =
    base !== undefined &&
    before.composedOf?.includes(base) &&
    after.composedOf?.includes(base) &&
    ctx.old.types.has(base) &&
    ctx.new.types.has(base);
  if (!shared) return descend(cursor, property.name);
  return { ...cursor, location: { ...typeLocation(base), path: [property.name] } };
}

function emitPropertyRemoved(
  ctx: DiffContext,
  property: Property,
  after: ObjectType,
  added: Property[],
  at: Cursor,
): void {
  const label = typeLabel(property.type);
  const successor = added
    .filter((p) => typeLabel(p.type) === label && isVisible(p, at))
    .map((p) => ({ name: p.name, score: nameSimilarity(property.name, p.name) }))
    .filter((c) => c.score >= 0.5)
    .sort((a, b) => b.score - a.score || compareStrings(a.name, b.name))[0];
  ctx.emit('property.removed', at, {
    before: label,
    details: {
      property: property.name,
      required: property.required,
      deprecated: property.deprecated === true,
      /** The new schema rejects unknown properties, so clients still sending this one will fail. */
      rejected: after.additional === false,
      ...(successor && { possibleRename: successor.name }),
      ...(property.tag !== undefined && {
        tag: property.tag,
        reserved: isReserved(after.reserved, property.name, property.tag),
      }),
    },
    old: property,
    new: after,
  });
}

function compareProperty(ctx: DiffContext, before: Property, after: Property, at: Cursor): void {
  const wasVisible = isVisible(before, at);
  const nowVisible = isVisible(after, at);
  if (wasVisible !== nowVisible) {
    ctx.emit(nowVisible ? 'property.access.relaxed' : 'property.access.restricted', at, {
      before: before.access ?? 'read-write',
      after: after.access ?? 'read-write',
      details: { property: after.name, required: nowVisible ? after.required : before.required },
      old: before,
      new: after,
    });
    return;
  }
  if (!wasVisible) return;

  if (before.name !== after.name) {
    ctx.emit('property.renamed', at, {
      before: before.name,
      after: after.name,
      details: { tag: before.tag ?? null },
      old: before,
      new: after,
    });
  }
  if ((before.group ?? null) !== (after.group ?? null)) {
    ctx.emit('property.group.changed', at, {
      before: before.group ?? null,
      after: after.group ?? null,
      details: { property: after.name },
      old: before,
      new: after,
    });
  }

  let skipNullability = false;
  if (before.required !== after.required) {
    ctx.emit(after.required ? 'property.became-required' : 'property.became-optional', at, {
      before: before.required,
      after: after.required,
      details: { property: after.name, hasDefault: after.type.default !== undefined },
      old: before,
      new: after,
    });
    skipNullability = at.direction === 'input' && ctx.new.document.semantics.nullableInputIsOptional;
  }
  if (after.deprecated && !before.deprecated) {
    ctx.emit('property.deprecated', at, { details: { property: after.name }, old: before, new: after });
  }
  if (before.arguments || after.arguments) {
    compareParameters(ctx, before.arguments ?? [], after.arguments ?? [], (parameter) => ({
      node: at.node,
      direction: 'input',
      textual: false,
      location: { ...at.location, path: [...at.location.path, `(${parameter.name})`] },
    }));
  }
  compareTypes(ctx, before.type, after.type, at, { skipNullability });
}

// --- Unions and intersections ------------------------------------------------------------------------------

type Structural = Exclude<TypeNode, RefType>;

function compareUnions(ctx: DiffContext, before: Structural, after: Structural, cursor: Cursor): void {
  // Nullability belongs to the union as a whole and has been compared already.
  const oldVariants = before.kind === 'union' ? before.variants : [withoutNull(before)];
  const newVariants = after.kind === 'union' ? after.variants : [withoutNull(after)];
  const { pairs, removed, added } = matchVariants(ctx, oldVariants, newVariants);

  for (const [from, to] of pairs) {
    compareTypes(ctx, from, to, descend(cursor, `<${variantLabel(to)}>`), { skipNullability: true });
  }

  // `string` -> `string | number` keeps every old value valid, so unmatched variants only count when no
  // remaining variant covers them. With nominal typing a look-alike under another name does not help.
  for (const variant of removed) {
    const covered = !ctx.nominal && newVariants.some((candidate) => coversOldInNew(ctx, variant, candidate));
    ctx.emit('union.variant.removed', cursor, {
      before: typeLabel(variant),
      details: { covered },
      old: variant,
      new: after,
    });
  }
  for (const variant of added) {
    const covered = !ctx.nominal && oldVariants.some((candidate) => coversNewInOld(ctx, variant, candidate));
    ctx.emit('union.variant.added', cursor, {
      after: typeLabel(variant),
      details: { covered },
      old: before,
      new: variant,
    });
  }
  if (before.kind === 'union' && after.kind === 'union') compareDiscriminators(ctx, before, after, cursor);
}

function withoutNull(node: Structural): Structural {
  if (!node.nullable) return node;
  const { nullable: _, ...rest } = node;
  return rest;
}

const coversOldInNew = (ctx: DiffContext, variant: TypeNode, candidate: TypeNode): boolean =>
  ctx.subset.input.isSubset(variant, candidate);
const coversNewInOld = (ctx: DiffContext, variant: TypeNode, candidate: TypeNode): boolean =>
  ctx.subset.output.isSubset(variant, candidate);

function variantLabel(node: TypeNode): string {
  return node.kind === 'ref' ? node.name : (node.title ?? typeLabel({ ...node, nullable: false }));
}

/**
 * Pairs union variants: by name, by identical content, through renamed references, and finally by kind when
 * exactly one candidate of that kind is left on each side.
 */
export function matchVariants(
  ctx: DiffContext,
  oldVariants: readonly TypeNode[],
  newVariants: readonly TypeNode[],
): { pairs: [TypeNode, TypeNode][]; removed: TypeNode[]; added: TypeNode[] } {
  const pairs: [TypeNode, TypeNode][] = [];
  const restOld = new Set(oldVariants);
  const restNew = new Set(newVariants);
  const take = (from: TypeNode, to: TypeNode): void => {
    pairs.push([from, to]);
    restOld.delete(from);
    restNew.delete(to);
  };
  const pairBy = (identify: (node: TypeNode, side: 'old' | 'new') => string | undefined): void => {
    for (const from of [...restOld]) {
      const id = identify(from, 'old');
      if (id === undefined) continue;
      for (const to of restNew) {
        if (identify(to, 'new') === id) {
          take(from, to);
          break;
        }
      }
    }
  };
  const uniqueBy = (identify: (node: TypeNode, side: 'old' | 'new') => string | undefined): void => {
    for (const from of [...restOld]) {
      const id = identify(from, 'old');
      if (id === undefined) continue;
      const rivals = [...restOld].filter((n) => identify(n, 'old') === id);
      const matches = [...restNew].filter((n) => identify(n, 'new') === id);
      if (rivals.length === 1 && matches.length === 1) take(from, matches[0]!);
    }
  };
  const index = (side: 'old' | 'new') => (side === 'old' ? ctx.old : ctx.new);

  pairBy((node) => (node.kind === 'ref' ? node.name : undefined));
  pairBy((node) => (node.kind === 'ref' ? undefined : structuralKey(node)));
  pairBy((node) => (node.kind === 'ref' || !node.title ? undefined : node.title));
  // References whose old name vanished and whose new name is unknown to the old document are rename candidates.
  uniqueBy((node, side) => {
    if (node.kind !== 'ref') return undefined;
    const other = side === 'old' ? ctx.new : ctx.old;
    if (other.types.has(node.name)) return undefined;
    const target = index(side).types.get(node.name);
    return target && structuralKey(target.type);
  });
  if (ctx.nominal) return { pairs, removed: [...restOld], added: [...restNew] };
  uniqueBy((node, side) => {
    const resolved = index(side).resolve(node)?.node;
    if (!resolved) return undefined;
    if (resolved.kind === 'scalar')
      return `scalar:${resolved.scalar === 'integer' ? 'number' : resolved.scalar}`;
    if (resolved.kind === 'enum') {
      return `scalar:${resolved.values.length > 0 ? literalScalar(resolved.values[0]!.value).replace('integer', 'number') : ''}`;
    }
    return resolved.kind;
  });
  return { pairs, removed: [...restOld], added: [...restNew] };
}

const structuralKeys = new WeakMap<TypeNode, string>();

/** Canonical form of a node without documentation, used to recognise identical inline schemas. */
export function structuralKey(node: TypeNode): string {
  let key = structuralKeys.get(node);
  if (key === undefined) {
    key = canonicalJson(stripDocumentation(node));
    structuralKeys.set(node, key);
  }
  return key;
}

const DOCUMENTATION_KEYS = new Set(['description', 'source', 'title', 'summary', 'deprecated', 'declaredIn']);

function stripDocumentation(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripDocumentation);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([k]) => !DOCUMENTATION_KEYS.has(k))
      // Default values and enum literals are data: a key called `title` inside them is significant.
      .map(([k, v]) => [k, k === 'default' || k === 'value' ? v : stripDocumentation(v)]),
  );
}

function compareDiscriminators(ctx: DiffContext, before: UnionType, after: UnionType, cursor: Cursor): void {
  const [from, to] = [before.discriminator, after.discriminator];
  if (!from && !to) return;
  if (from?.property !== to?.property) {
    ctx.emit('union.discriminator.changed', cursor, {
      before: from?.property ?? null,
      after: to?.property ?? null,
      details: { aspect: 'property' },
      old: before,
      new: after,
    });
    return;
  }
  const newMapping = new Map(to!.mapping.map((m) => [m.value, m.type]));
  for (const { value, type } of from!.mapping) {
    const target = newMapping.get(value);
    const expected = ctx.renamedTypes.get(type) ?? type;
    if (target === type || target === expected) continue;
    // A missing entry matters only if the variant is still there under another tag.
    const stillPresent = after.variants.some(
      (v) => v.kind === 'ref' && (v.name === type || v.name === expected),
    );
    if (target === undefined && !stillPresent) continue;
    ctx.emit('union.discriminator.changed', cursor, {
      before: `${value} → ${type}`,
      after: target === undefined ? null : `${value} → ${target}`,
      details: { aspect: 'mapping', value },
      old: before,
      new: after,
    });
  }
}

function compareIntersections(ctx: DiffContext, before: Structural, after: Structural, cursor: Cursor): void {
  const oldMembers = before.kind === 'intersection' ? before.members : [before];
  const newMembers = after.kind === 'intersection' ? after.members : [after];
  const { pairs, removed, added } = matchVariants(ctx, oldMembers, newMembers);
  for (const [from, to] of pairs) compareTypes(ctx, from, to, cursor, { skipNullability: true });
  // Dropping a member lifts a restriction; adding one imposes it.
  if (removed.length === 0 && added.length === 0) return;
  const relation: TypeRelation =
    added.length === 0 ? 'widened' : removed.length === 0 ? 'narrowed' : 'incompatible';
  emitTypeChange(ctx, before, after, relation, cursor, { composition: true });
}
