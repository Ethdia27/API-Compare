import { typeLabel } from '../document-index.js';
import type { Parameter } from '../ir.js';
import type { Cursor, DiffContext } from './context.js';
import { nameSimilarity } from './similarity.js';
import { compareTypes } from './types.js';

export type ParameterCursor = (parameter: Parameter) => Cursor;

/** Header names are case-insensitive; everything else is matched verbatim. */
function identity(parameter: Parameter): string {
  const name = parameter.in === 'header' ? parameter.name.toLowerCase() : parameter.name;
  return `${parameter.in}:${name}`;
}

/** Compares HTTP parameters and GraphQL arguments. Path parameters must already be paired by position. */
export function compareParameters(
  ctx: DiffContext,
  before: readonly Parameter[],
  after: readonly Parameter[],
  cursorFor: ParameterCursor,
): void {
  const newById = new Map(after.map((p) => [identity(p), p]));
  const removed: Parameter[] = [];
  const matched = new Set<Parameter>();
  for (const parameter of before) {
    const match = newById.get(identity(parameter));
    if (match) {
      matched.add(match);
      compareParameter(ctx, parameter, match, cursorFor(match));
    } else {
      removed.push(parameter);
    }
  }
  const added = new Set(after.filter((p) => !matched.has(p)));

  for (const parameter of removed) {
    const at = cursorFor(parameter);
    const moved = [...added].find((p) => p.name.toLowerCase() === parameter.name.toLowerCase());
    if (moved) {
      added.delete(moved);
      ctx.emit('parameter.moved', at, {
        before: parameter.in,
        after: moved.in,
        details: { parameter: parameter.name, required: moved.required, wasRequired: parameter.required },
        old: parameter,
        new: moved,
      });
      compareTypes(ctx, parameter.type, moved.type, cursorFor(moved));
      continue;
    }
    const successor = [...added].find(
      (p) =>
        p.in === parameter.in &&
        typeLabel(p.type) === typeLabel(parameter.type) &&
        nameSimilarity(p.name, parameter.name) >= 0.5,
    );
    ctx.emit('parameter.removed', at, {
      before: typeLabel(parameter.type),
      details: {
        parameter: parameter.name,
        in: parameter.in,
        required: parameter.required,
        deprecated: parameter.deprecated,
        ...(successor && { possibleRename: successor.name }),
      },
      old: parameter,
    });
  }
  for (const parameter of added) {
    ctx.emit('parameter.added', cursorFor(parameter), {
      after: typeLabel(parameter.type),
      details: {
        parameter: parameter.name,
        in: parameter.in,
        required: parameter.required,
        hasDefault: parameter.type.default !== undefined,
      },
      new: parameter,
    });
  }
}

function compareParameter(ctx: DiffContext, before: Parameter, after: Parameter, at: Cursor): void {
  let skipNullability = false;
  if (before.required !== after.required) {
    ctx.emit(after.required ? 'parameter.became-required' : 'parameter.became-optional', at, {
      before: before.required,
      after: after.required,
      details: { parameter: after.name, in: after.in, hasDefault: after.type.default !== undefined },
      old: before,
      new: after,
    });
    skipNullability = ctx.new.document.semantics.nullableInputIsOptional;
  }
  if (after.deprecated && !before.deprecated) {
    ctx.emit('parameter.deprecated', at, { details: { parameter: after.name }, old: before, new: after });
  }
  // Serialisation is only declared for types it matters for; a change of type is reported as such.
  if (before.serialization && after.serialization && before.serialization !== after.serialization) {
    ctx.emit('parameter.serialization.changed', at, {
      before: before.serialization,
      after: after.serialization,
      details: { parameter: after.name },
      old: before,
      new: after,
    });
  }
  if (ctx.options.includeDocumentation && before.description !== after.description) {
    ctx.emit('documentation.changed', at, {
      before: before.description ?? null,
      after: after.description ?? null,
      old: before,
      new: after,
    });
  }
  compareTypes(ctx, before.type, after.type, at, { skipNullability });
}
