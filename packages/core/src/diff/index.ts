import { forEachChildType } from '../document-index.js';
import type { ChangeFact } from '../facts.js';
import type { ApiDocument, Direction, NamedType, Operation, TypeNode } from '../ir.js';
import { compareStrings } from '../util.js';
import { DiffContext, type DiffOptions, typeLocation, type UsageNode } from './context.js';
import { compareOperations } from './operations.js';
import { compareSecuritySchemes } from './security.js';
import { compareNamedTypes, structuralKey } from './types.js';

export type { DiffOptions } from './context.js';

/** One place an operation reaches a changed type through, for example `response 200`. */
export interface OperationUsage {
  operation: string;
  usage: string;
  direction: Direction;
}

export interface DiffResult {
  facts: ChangeFact[];
  /** Operations that can observe a fact, found by walking the type graph backwards. */
  usagesOf(fact: ChangeFact): OperationUsage[];
}

/**
 * Structural comparison of two documents. Reports facts only: no judgement about compatibility is made here.
 *
 * Shared types are compared once per direction however many operations use them, which keeps the cost linear in
 * the size of the documents and terminates on recursive schemas.
 */
export function diffDocuments(
  oldDocument: ApiDocument,
  newDocument: ApiDocument,
  options: DiffOptions = {},
): DiffResult {
  const ctx = new DiffContext(oldDocument, newDocument, options);
  compareInfo(ctx);
  compareServers(ctx);
  compareOperations(ctx);
  compareSecuritySchemes(ctx);
  exposeRootTypes(ctx);
  drainPairs(ctx);
  compareTypeInventory(ctx);
  drainPairs(ctx);
  return { facts: ctx.collectFacts(), usagesOf: usageResolver(ctx) };
}

function drainPairs(ctx: DiffContext): void {
  for (let node = ctx.pairQueue.shift(); node !== undefined; node = ctx.pairQueue.shift()) {
    compareNamedTypes(ctx, node);
  }
}

function compareInfo(ctx: DiffContext): void {
  const from = ctx.old.document.info.version;
  const to = ctx.new.document.info.version;
  if (from !== to) {
    ctx.emit(
      'api.version.changed',
      { location: { scope: 'api', owner: 'api', label: 'API', name: 'version', path: [] } },
      { before: from, after: to },
    );
  }
}

function compareServers(ctx: DiffContext): void {
  const oldUrls = new Map(ctx.old.document.servers.map((s) => [s.url, s]));
  const newUrls = new Map(ctx.new.document.servers.map((s) => [s.url, s]));
  const at = (url: string) => ({
    location: {
      scope: 'api' as const,
      owner: 'api',
      label: 'API',
      section: 'server' as const,
      name: url,
      path: [],
    },
  });
  for (const [url, server] of oldUrls) {
    // Documents often gain a server list later; only a URL that was promised can be withdrawn.
    if (!newUrls.has(url)) {
      ctx.emit('server.removed', at(url), { before: url, details: { remaining: newUrls.size }, old: server });
    }
  }
  for (const [url, server] of newUrls)
    if (!oldUrls.has(url)) ctx.emit('server.added', at(url), { after: url, new: server });
}

const exposureOf = (type: NamedType | undefined): Direction[] => type?.exposed ?? [];

function exposeRootTypes(ctx: DiffContext): void {
  for (const [name, before] of ctx.old.types) {
    const after = ctx.new.types.get(name);
    if (!after) continue;
    for (const direction of exposureOf(before)) {
      const root = ctx.node({ kind: 'root', type: name, direction });
      ctx.link(root, ctx.node({ kind: 'type', oldName: name, newName: name, direction }));
    }
  }
}

/** Added, removed, renamed and unreferenced types. Runs last because it depends on what was reached. */
function compareTypeInventory(ctx: DiffContext): void {
  const reached = reachedTypes(ctx);
  const removed = [...ctx.old.types.values()].filter((t) => !ctx.new.types.has(t.name));
  const added = [...ctx.new.types.values()].filter((t) => !ctx.old.types.has(t.name));
  const renamedTo = new Set(ctx.renamedTypes.values());

  // Types that no operation refers to can only be recognised as renamed by identical, unambiguous content.
  const orphans = groupByStructure(added.filter((t) => !renamedTo.has(t.name)));
  for (const [key, group] of groupByStructure(removed.filter((t) => !ctx.renamedTypes.has(t.name)))) {
    const matches = orphans.get(key) ?? [];
    if (group.length !== 1 || matches.length !== 1 || isTrivial(group[0]!)) continue;
    ctx.renamedTypes.set(group[0]!.name, matches[0]!.name);
    renamedTo.add(matches[0]!.name);
  }

  for (const [from, to] of ctx.renamedTypes) {
    ctx.emit(
      'type.renamed',
      { location: typeLocation(from) },
      {
        before: from,
        after: to,
        details: { nominal: ctx.nominal },
        old: ctx.old.types.get(from),
        new: ctx.new.types.get(to),
      },
    );
  }
  for (const type of removed) {
    if (ctx.renamedTypes.has(type.name)) continue;
    ctx.emit(
      'type.removed',
      { location: typeLocation(type.name) },
      {
        before: type.name,
        details: { exposed: type.exposed !== undefined, nominal: ctx.nominal },
        old: type,
      },
    );
  }
  for (const type of added) {
    if (renamedTo.has(type.name)) continue;
    ctx.emit(
      'type.added',
      { location: typeLocation(type.name) },
      {
        after: type.name,
        details: { exposed: type.exposed !== undefined },
        new: type,
      },
    );
  }
  for (const [name, before] of ctx.old.types) {
    const after = ctx.new.types.get(name);
    if (!after || reached.has(name) || structuralKey(before.type) === structuralKey(after.type)) continue;
    ctx.emit(
      'type.unreferenced.changed',
      { location: typeLocation(name) },
      {
        before: name,
        after: name,
        old: before,
        new: after,
      },
    );
  }
}

function groupByStructure(types: readonly NamedType[]): Map<string, NamedType[]> {
  const groups = new Map<string, NamedType[]>();
  for (const type of types) {
    const key = structuralKey(type.type);
    const group = groups.get(key);
    if (group) group.push(type);
    else groups.set(key, [type]);
  }
  return groups;
}

/** An empty object or bare scalar matches too many unrelated types to be evidence of a rename. */
function isTrivial(type: NamedType): boolean {
  return type.type.kind === 'object'
    ? type.type.properties.length === 0
    : type.type.kind !== 'enum' && type.type.kind !== 'union';
}

/** Types compared directly, plus the bases that were flattened into them. */
function reachedTypes(ctx: DiffContext): Set<string> {
  const reached = new Set<string>();
  const visit = (index: typeof ctx.old, name: string): void => {
    if (reached.has(name)) return;
    reached.add(name);
    const type = index.types.get(name)?.type;
    if (type) for (const base of composedNames(type)) visit(index, base);
  };
  for (const node of ctx.nodes) {
    if (node.kind !== 'type') continue;
    visit(ctx.old, node.oldName);
    visit(ctx.new, node.newName);
  }
  // Compositions written inline in an operation never produce a pair of their own.
  for (const index of [ctx.old, ctx.new]) {
    for (const operation of index.document.operations) {
      for (const type of operationTypes(operation))
        for (const name of composedNames(type)) visit(index, name);
    }
  }
  return reached;
}

/** Named schemas flattened into a node or into any type nested in it. */
function composedNames(node: TypeNode, into: Set<string> = new Set()): Set<string> {
  if (node.kind === 'object') for (const name of node.composedOf ?? []) into.add(name);
  forEachChildType(node, (child) => composedNames(child, into));
  return into;
}

function operationTypes(operation: Operation): TypeNode[] {
  return [
    ...operation.parameters.map((p) => p.type),
    ...(operation.request?.content ?? []).map((c) => c.type),
    ...operation.responses.flatMap((r) => [...r.content.map((c) => c.type), ...r.headers.map((h) => h.type)]),
  ];
}

function usageResolver(ctx: DiffContext): (fact: ChangeFact) => OperationUsage[] {
  const cache = new Map<string, OperationUsage[]>();
  const stamp = new Int32Array(ctx.nodes.length);
  let run = 0;
  return (fact) => {
    const origins = [...fact.origins].sort((a, b) => a - b);
    const cacheKey = origins.join(',');
    const cached = cache.get(cacheKey);
    if (cached) return cached;
    run++;
    const found: OperationUsage[] = [];
    const stack = [...origins];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (stamp[id] === run) continue;
      stamp[id] = run;
      const node: UsageNode = ctx.nodes[id]!;
      if (node.kind === 'operation') {
        found.push({ operation: node.operation, usage: node.usage, direction: node.direction });
      }
      for (const user of ctx.usedBy[id]!) stack.push(user);
    }
    found.sort((a, b) => compareStrings(a.operation, b.operation) || compareStrings(a.usage, b.usage));
    cache.set(cacheKey, found);
    return found;
  };
}
