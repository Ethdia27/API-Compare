import { collectReferences, typeLabel } from '../document-index.js';
import { type ChangeLocation, responseLabel } from '../facts.js';
import type { Direction, MediaContent, Operation, Parameter, RequestBody, Response } from '../ir.js';
import { compareStrings, jsonEquals } from '../util.js';
import type { Cursor, DiffContext } from './context.js';
import { compareParameters } from './parameters.js';
import { compareSecurity } from './security.js';
import { assign, type Candidate, dice, jaccard, nameTokens } from './similarity.js';
import { compareTypes } from './types.js';

/** Minimum score for treating a removed and an added operation as one renamed operation. */
const RENAME_THRESHOLD = 0.7;
/** Above this many old/new combinations only operations sharing an identifier or a last segment are scored. */
const RENAME_EXHAUSTIVE_LIMIT = 250_000;

function operationLocation(operation: Operation): ChangeLocation {
  return { scope: 'operation', owner: operation.id, label: operation.label, path: [] };
}

export function compareOperations(ctx: DiffContext): void {
  const removed: Operation[] = [];
  for (const before of ctx.old.operations.values()) {
    const after = ctx.new.operations.get(before.id);
    if (after) compareOperation(ctx, before, after);
    else removed.push(before);
  }
  const added = [...ctx.new.operations.values()].filter((op) => !ctx.old.operations.has(op.id));
  const renames = findRenames(removed, added);
  const renamedTo = new Map(renames.map((r) => [r.old, r]));
  const renamedNew = new Set(renames.map((r) => r.new));

  for (const before of removed) {
    const rename = renamedTo.get(before.id);
    if (rename) {
      const after = ctx.new.operations.get(rename.new)!;
      ctx.emit(
        'operation.renamed',
        { location: operationLocation(before), node: usageNode(ctx, before, 'operation', 'input') },
        {
          before: before.label,
          after: after.label,
          details: { confidence: Math.round(rename.score * 100) / 100, deprecated: before.deprecated },
          old: before,
          new: after,
        },
      );
      compareOperation(ctx, before, after, true);
      continue;
    }
    ctx.emit(
      'operation.removed',
      { location: operationLocation(before), node: usageNode(ctx, before, 'operation', 'input') },
      {
        before: before.label,
        details: {
          kind: before.kind,
          deprecated: before.deprecated,
          ...(before.sunset !== undefined && { sunset: before.sunset }),
        },
        old: before,
      },
    );
  }
  for (const after of added) {
    if (renamedNew.has(after.id)) continue;
    ctx.emit(
      'operation.added',
      { location: operationLocation(after), node: usageNode(ctx, after, 'operation', 'input') },
      { after: after.label, details: { kind: after.kind }, new: after },
    );
  }
}

function usageNode(ctx: DiffContext, operation: Operation, usage: string, direction: Direction): number {
  return ctx.node({ kind: 'operation', operation: operation.id, usage, direction });
}

function compareOperation(ctx: DiffContext, before: Operation, after: Operation, renamed = false): void {
  const location = operationLocation(after);
  const node = usageNode(ctx, after, 'operation', 'input');
  const at = { location, node };
  const pair = { old: before, new: after };

  if (after.deprecated !== before.deprecated) {
    ctx.emit(after.deprecated ? 'operation.deprecated' : 'operation.undeprecated', at, {
      details: after.sunset === undefined ? {} : { sunset: after.sunset },
      ...pair,
    });
  }
  if (before.operationId !== after.operationId && before.operationId !== undefined) {
    ctx.emit('operation.id.changed', at, {
      before: before.operationId,
      after: after.operationId ?? null,
      ...pair,
    });
  }
  const names = [...new Set([...before.attributes, ...after.attributes].map((a) => a.name))].sort(
    compareStrings,
  );
  for (const name of names) {
    const from = before.attributes.find((a) => a.name === name)?.value;
    const to = after.attributes.find((a) => a.name === name)?.value;
    if (jsonEquals(from, to)) continue;
    ctx.emit('operation.attribute.changed', at, {
      before: from ?? null,
      after: to ?? null,
      details: { attribute: name },
      ...pair,
    });
  }
  if (ctx.options.includeDocumentation) {
    const from = [before.summary, before.description].filter(Boolean).join('\n\n');
    const to = [after.summary, after.description].filter(Boolean).join('\n\n');
    if (from !== to) ctx.emit('documentation.changed', at, { before: from, after: to, ...pair });
  }

  compareSecurity(ctx, before, after, location, usageNode(ctx, after, 'security', 'input'));
  compareParameters(ctx, alignPathParameters(ctx, before, after, renamed), after.parameters, (parameter) => ({
    node: usageNode(ctx, after, `${parameter.in} parameter ${parameter.name}`, 'input'),
    direction: 'input',
    textual: parameter.in !== 'argument',
    location: { ...location, section: 'parameter', name: parameter.name, parameterIn: parameter.in },
  }));
  compareRequests(ctx, before.request, after.request, after, location);
  compareResponses(ctx, before, after, location);
}

/**
 * Path parameters are positional on the wire: `/users/{id}` and `/users/{userId}` are the same URL. The old
 * parameters are renamed to their new names before comparison, and the rename is reported on its own.
 */
function alignPathParameters(
  ctx: DiffContext,
  before: Operation,
  after: Operation,
  renamed: boolean,
): Parameter[] {
  const oldNames = pathParameterNames(before.path);
  const newNames = pathParameterNames(after.path);
  if (renamed && oldNames.length !== newNames.length) return before.parameters;
  const mapping = new Map<string, string>();
  oldNames.forEach((name, i) => {
    const target = newNames[i];
    if (target === undefined || target === name) return;
    mapping.set(name, target);
    ctx.emit(
      'operation.path-parameter.renamed',
      {
        location: { ...operationLocation(after), section: 'parameter', name: target, parameterIn: 'path' },
        node: usageNode(ctx, after, 'operation', 'input'),
      },
      { before: name, after: target, old: before, new: after },
    );
  });
  if (mapping.size === 0) return before.parameters;
  return before.parameters.map((p) =>
    p.in === 'path' && mapping.has(p.name) ? { ...p, name: mapping.get(p.name)! } : p,
  );
}

function pathParameterNames(path: string | undefined): string[] {
  return [...(path ?? '').matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]!);
}

function compareRequests(
  ctx: DiffContext,
  before: RequestBody | undefined,
  after: RequestBody | undefined,
  operation: Operation,
  location: ChangeLocation,
): void {
  const node = usageNode(ctx, operation, 'request', 'input');
  const at = { location: { ...location, section: 'request' as const }, direction: 'input' as const, node };
  if (!before && !after) return;
  if (!before) {
    ctx.emit('request.added', at, { details: { required: after!.required }, new: after });
    return;
  }
  if (!after) {
    ctx.emit('request.removed', at, { details: { required: before.required }, old: before });
    return;
  }
  if (before.required !== after.required) {
    ctx.emit(after.required ? 'request.became-required' : 'request.became-optional', at, {
      before: before.required,
      after: after.required,
      old: before,
      new: after,
    });
  }
  compareContent(ctx, before.content, after.content, 'request', {
    node,
    direction: 'input',
    textual: false,
    location: at.location,
  });
}

/** Media types are matched without parameters such as `charset`, case-insensitively. */
function mediaKey(mediaType: string): string {
  return mediaType.split(';')[0]!.trim().toLowerCase();
}

function coveredByRange(mediaType: string, content: readonly MediaContent[]): boolean {
  const [type] = mediaKey(mediaType).split('/');
  return content.some((c) => ['*/*', '*', `${type}/*`].includes(mediaKey(c.mediaType)));
}

function compareContent(
  ctx: DiffContext,
  before: readonly MediaContent[],
  after: readonly MediaContent[],
  section: 'request' | 'response',
  cursor: Cursor,
): void {
  const oldByKey = new Map(before.map((c) => [mediaKey(c.mediaType), c]));
  const newByKey = new Map(after.map((c) => [mediaKey(c.mediaType), c]));
  const at = (mediaType: string): Cursor => ({ ...cursor, location: { ...cursor.location, mediaType } });
  for (const [key, from] of oldByKey) {
    const to = newByKey.get(key);
    if (to) {
      compareTypes(ctx, from.type, to.type, at(to.mediaType));
      continue;
    }
    ctx.emit(`${section}.media-type.removed`, at(from.mediaType), {
      before: from.mediaType,
      details: { covered: coveredByRange(from.mediaType, after), remaining: after.length },
      old: from,
    });
  }
  for (const [key, to] of newByKey) {
    if (oldByKey.has(key)) continue;
    ctx.emit(`${section}.media-type.added`, at(to.mediaType), {
      after: to.mediaType,
      details: { covered: coveredByRange(to.mediaType, before), previously: before.length },
      new: to,
    });
  }
}

function compareResponses(
  ctx: DiffContext,
  before: Operation,
  after: Operation,
  location: ChangeLocation,
): void {
  const newByStatus = new Map(after.responses.map((r) => [r.status.toUpperCase(), r]));
  const oldStatuses = new Set(before.responses.map((r) => r.status.toUpperCase()));
  const removed: Response[] = [];
  for (const response of before.responses) {
    const match = newByStatus.get(response.status.toUpperCase());
    if (match) compareResponse(ctx, response, match, after, location);
    else removed.push(response);
  }
  const added = after.responses.filter((r) => !oldStatuses.has(r.status.toUpperCase()));

  // `200` replaced by `201` is one decision by the author, so report it as such and still compare the bodies.
  const lost = removed.filter((r) => r.outcome === 'success');
  const gained = added.filter((r) => r.outcome === 'success');
  if (lost.length === 1 && gained.length === 1) {
    const [from, to] = [lost[0]!, gained[0]!];
    ctx.emit('response.status.changed', responseCursor(ctx, after, location, from), {
      before: from.status,
      after: to.status,
      old: from,
      new: to,
    });
    compareResponse(ctx, from, to, after, location);
    removed.splice(removed.indexOf(from), 1);
    added.splice(added.indexOf(to), 1);
  }

  for (const response of removed) {
    const covering = coveringStatus(response.status, after.responses);
    ctx.emit('response.removed', responseCursor(ctx, after, location, response), {
      before: response.status,
      details: { outcome: response.outcome, ...(covering && { coveredBy: covering.status }) },
      old: response,
      new: after,
    });
  }
  for (const response of added) {
    const covering = coveringStatus(response.status, before.responses);
    ctx.emit('response.added', responseCursor(ctx, after, location, response), {
      after: response.status,
      details: { outcome: response.outcome, ...(covering && { coveredBy: covering.status }) },
      new: response,
    });
  }
}

/** The range (`4XX`) or `default` response that describes a status not listed explicitly. */
function coveringStatus(status: string, responses: readonly Response[]): Response | undefined {
  const range = /^[1-5]\d\d$/.test(status) ? `${status[0]}XX` : undefined;
  return (
    responses.find((r) => range !== undefined && r.status.toUpperCase() === range) ??
    (status === 'default' ? undefined : responses.find((r) => r.status === 'default'))
  );
}

function responseCursor(
  ctx: DiffContext,
  operation: Operation,
  location: ChangeLocation,
  response: Response,
): Cursor {
  return {
    node: usageNode(ctx, operation, responseLabel(response.status), 'output'),
    direction: 'output',
    textual: false,
    location: { ...location, section: 'response', status: response.status },
  };
}

function compareResponse(
  ctx: DiffContext,
  before: Response,
  after: Response,
  operation: Operation,
  location: ChangeLocation,
): void {
  const cursor = responseCursor(ctx, operation, location, after);
  compareContent(ctx, before.content, after.content, 'response', cursor);
  compareHeaders(ctx, before, after, cursor);
  if (ctx.options.includeDocumentation && before.description !== after.description) {
    ctx.emit('documentation.changed', cursor, {
      before: before.description ?? null,
      after: after.description ?? null,
      old: before,
      new: after,
    });
  }
}

function compareHeaders(ctx: DiffContext, before: Response, after: Response, cursor: Cursor): void {
  const at = (header: Parameter): Cursor => ({
    ...cursor,
    textual: true,
    location: { ...cursor.location, section: 'response-header', name: header.name },
  });
  const newByName = new Map(after.headers.map((h) => [h.name.toLowerCase(), h]));
  const oldNames = new Set(before.headers.map((h) => h.name.toLowerCase()));
  for (const header of before.headers) {
    const match = newByName.get(header.name.toLowerCase());
    if (!match) {
      ctx.emit('response.header.removed', at(header), {
        before: typeLabel(header.type),
        details: { header: header.name, required: header.required },
        old: header,
      });
      continue;
    }
    if (match.required !== header.required) {
      ctx.emit(
        match.required ? 'response.header.became-required' : 'response.header.became-optional',
        at(match),
        {
          before: header.required,
          after: match.required,
          details: { header: header.name },
          old: header,
          new: match,
        },
      );
    }
    compareTypes(ctx, header.type, match.type, at(match));
  }
  for (const header of after.headers) {
    if (!oldNames.has(header.name.toLowerCase())) {
      ctx.emit('response.header.added', at(header), {
        after: typeLabel(header.type),
        details: { header: header.name, required: header.required },
        new: header,
      });
    }
  }
}

// --- Rename detection --------------------------------------------------------------------------------------

/** Exported for tests. Purely structural: names, signatures and explicit identifiers. */
export function findRenames(removed: readonly Operation[], added: readonly Operation[]): Candidate[] {
  if (removed.length === 0 || added.length === 0) return [];
  const newProfiles = added.map(profile);
  const exhaustive = removed.length * added.length <= RENAME_EXHAUSTIVE_LIMIT;
  const buckets = new Map<string, Profile[]>();
  if (!exhaustive) {
    for (const p of newProfiles) {
      for (const key of p.keys) buckets.set(key, [...(buckets.get(key) ?? []), p]);
    }
  }
  const candidates: Candidate[] = [];
  for (const before of removed.map(profile)) {
    const pool = exhaustive ? newProfiles : new Set(before.keys.flatMap((key) => buckets.get(key) ?? []));
    for (const after of pool) {
      const score = renameScore(before, after);
      if (score >= RENAME_THRESHOLD)
        candidates.push({ old: before.operation.id, new: after.operation.id, score });
    }
  }
  return assign(candidates, RENAME_THRESHOLD);
}

interface Profile {
  operation: Operation;
  tokens: string[];
  groupTokens: string[];
  /** What a client sees when calling the operation, as a set of features. */
  shape: Set<string>;
  keys: string[];
}

function profile(operation: Operation): Profile {
  const { group, label } = operation;
  // `Query.user` in group `Query`: the shared prefix is no evidence for a relationship, so keep it apart.
  const local = operation.path ?? (label.startsWith(group) ? label.slice(group.length) : label);
  const tokens = nameTokens(local);
  const groupTokens = operation.path === undefined ? nameTokens(group) : [];
  const shape = new Set<string>();
  for (const p of operation.parameters) if (p.in !== 'path') shape.add(`${p.in}:${p.name}`);
  const addContent = (prefix: string, content: readonly MediaContent[]): void => {
    for (const { type } of content) {
      // Package names change together with the operation, for example `acme.v1.User` -> `acme.v2.User`.
      for (const name of collectReferences(type)) shape.add(`${prefix}:${name.split('.').at(-1)}`);
      if (type.kind === 'object') for (const p of type.properties) shape.add(`${prefix}.${p.name}`);
      else if (type.kind !== 'ref') shape.add(`${prefix}=${typeLabel(type)}`);
    }
  };
  if (operation.request) addContent('request', operation.request.content);
  for (const r of operation.responses) if (r.outcome === 'success') addContent('response', r.content);
  const keys = [`tail:${tokens.at(-1) ?? ''}`];
  if (operation.operationId) keys.push(`id:${operation.operationId}`);
  return { operation, tokens, groupTokens, shape, keys };
}

function renameScore(before: Profile, after: Profile): number {
  const [a, b] = [before.operation, after.operation];
  if (a.kind !== b.kind || a.method !== b.method) return 0;
  if (a.path !== undefined && pathParameterNames(a.path).length !== pathParameterNames(b.path).length)
    return 0;
  const sameGroup = 0.5 + 0.5 * dice(before.groupTokens, after.groupTokens);
  const parts: [weight: number, score: number][] = [[0.4, dice(before.tokens, after.tokens) * sameGroup]];
  // Two operations without any payload look alike, which says nothing about whether they are related.
  if (before.shape.size > 0 || after.shape.size > 0) parts.push([0.35, jaccard(before.shape, after.shape)]);
  if (a.operationId && b.operationId) parts.push([0.25, a.operationId === b.operationId ? 1 : 0]);
  const weight = parts.reduce((sum, [w]) => sum + w, 0);
  return parts.reduce((sum, [w, s]) => sum + w * s, 0) / weight;
}
