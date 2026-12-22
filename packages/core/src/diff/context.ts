import { DocumentIndex } from '../document-index.js';
import type { ChangeCode, ChangeFact, ChangeLocation } from '../facts.js';
import type { ApiDocument, Direction, JsonValue } from '../ir.js';
import { SubsetChecker } from '../relations.js';
import { canonicalJson } from '../util.js';

/** Position of the comparison: which way data flows, and where facts should be reported. */
export interface Cursor {
  /** Usage-graph node the comparison is running for. */
  node: number;
  direction: Direction;
  location: ChangeLocation;
  /** Values are serialised as text (query, path, header, cookie), so numbers are also valid strings. */
  textual: boolean;
}

export type UsageNode =
  | { kind: 'operation'; operation: string; usage: string; direction: Direction }
  | { kind: 'root'; type: string; direction: Direction }
  | { kind: 'type'; oldName: string; newName: string; direction: Direction };

export interface DiffOptions {
  /** Report changes to descriptions and summaries. Off by default because they never affect compatibility. */
  includeDocumentation?: boolean;
}

/** Mutable state of one comparison run. */
export class DiffContext {
  readonly old: DocumentIndex;
  readonly new: DocumentIndex;
  readonly options: DiffOptions;
  readonly nodes: UsageNode[] = [];
  /** Reverse edges: for each node, the nodes that use it. */
  readonly usedBy: Set<number>[] = [];
  readonly pairQueue: number[] = [];
  readonly renamedTypes = new Map<string, string>();
  readonly subset: { input: SubsetChecker; output: SubsetChecker };
  private readonly nodeIds = new Map<string, number>();
  private readonly facts = new Map<string, ChangeFact>();

  constructor(oldDocument: ApiDocument, newDocument: ApiDocument, options: DiffOptions = {}) {
    this.old = new DocumentIndex(oldDocument);
    this.new = new DocumentIndex(newDocument);
    this.options = options;
    this.subset = {
      input: new SubsetChecker(this.old, this.new),
      output: new SubsetChecker(this.new, this.old),
    };
  }

  /** Type names are part of the contract in at least one of the documents. */
  get nominal(): boolean {
    return this.old.document.semantics.nominalTypes && this.new.document.semantics.nominalTypes;
  }

  node(node: UsageNode): number {
    const key = canonicalJson(node);
    const existing = this.nodeIds.get(key);
    if (existing !== undefined) return existing;
    const id = this.nodes.length;
    this.nodes.push(node);
    this.usedBy.push(new Set());
    this.nodeIds.set(key, id);
    if (node.kind === 'type') this.pairQueue.push(id);
    return id;
  }

  link(user: number, used: number): void {
    if (user !== used) this.usedBy[used]!.add(user);
  }

  emit(
    code: ChangeCode,
    at: { location: ChangeLocation; direction?: Direction; node?: number },
    data: {
      before?: JsonValue;
      after?: JsonValue;
      details?: Record<string, JsonValue>;
      old?: { source?: string } | undefined;
      new?: { source?: string } | undefined;
    } = {},
  ): void {
    // Details belong to the key: two alternatives may share a label yet deserve different verdicts.
    const key = canonicalJson([
      code,
      at.direction ?? null,
      at.location,
      data.before ?? null,
      data.after ?? null,
      data.details ?? null,
    ]);
    const existing = this.facts.get(key);
    if (existing) {
      if (at.node !== undefined && !existing.origins.includes(at.node)) existing.origins.push(at.node);
      return;
    }
    const fact: ChangeFact = {
      code,
      location: at.location,
      details: data.details ?? {},
      sources: {},
      origins: at.node === undefined ? [] : [at.node],
    };
    if (at.direction) fact.direction = at.direction;
    if (data.before !== undefined) fact.before = data.before;
    if (data.after !== undefined) fact.after = data.after;
    if (data.old?.source !== undefined) fact.sources.old = data.old.source;
    if (data.new?.source !== undefined) fact.sources.new = data.new.source;
    this.facts.set(key, fact);
  }

  collectFacts(): ChangeFact[] {
    return [...this.facts.values()];
  }
}

export function descend(cursor: Cursor, ...segments: string[]): Cursor {
  return {
    ...cursor,
    location: { ...cursor.location, path: [...cursor.location.path, ...segments] },
  };
}

export function typeLocation(name: string, label = name): ChangeLocation {
  return { scope: 'type', owner: name, label, path: [] };
}
