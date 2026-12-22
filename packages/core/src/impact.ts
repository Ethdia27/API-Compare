import { collectReferences, DocumentIndex } from './document-index.js';
import { responseLabel } from './facts.js';
import type { ApiDocument, Operation, TypeNode } from './ir.js';
import { compareStrings } from './util.js';

export interface TypeImpact {
  type: string;
  /** Types that refer to it directly. */
  directDependents: string[];
  /** Types that reach it through any number of references. */
  allDependents: string[];
  operations: { id: string; label: string; usages: string[] }[];
}

/** Static dependency graph of one document: what would be affected if a shared type changed? */
export class DependencyGraph {
  private readonly dependents = new Map<string, Set<string>>();
  private readonly operationUses = new Map<string, Map<Operation, Set<string>>>();
  private readonly index: DocumentIndex;

  constructor(document: ApiDocument) {
    this.index = new DocumentIndex(document);
    for (const { name, type } of document.types) {
      for (const used of collectReferences(type)) {
        const set = this.dependents.get(used) ?? new Set();
        set.add(name);
        this.dependents.set(used, set);
      }
    }
    for (const operation of document.operations) {
      const use = (type: TypeNode, usage: string): void => {
        for (const name of collectReferences(type)) {
          const byOperation = this.operationUses.get(name) ?? new Map<Operation, Set<string>>();
          byOperation.set(operation, (byOperation.get(operation) ?? new Set()).add(usage));
          this.operationUses.set(name, byOperation);
        }
      };
      for (const p of operation.parameters) use(p.type, `${p.in} parameter ${p.name}`);
      for (const c of operation.request?.content ?? []) use(c.type, 'request');
      for (const r of operation.responses) {
        const usage = responseLabel(r.status);
        for (const c of r.content) use(c.type, usage);
        for (const h of r.headers) use(h.type, usage);
      }
    }
  }

  impactOf(type: string): TypeImpact {
    if (!this.index.types.has(type)) throw new Error(`Unknown type "${type}".`);
    const all = new Set<string>();
    const stack = [type];
    while (stack.length > 0) {
      for (const dependent of this.dependents.get(stack.pop()!) ?? []) {
        if (dependent === type || all.has(dependent)) continue;
        all.add(dependent);
        stack.push(dependent);
      }
    }
    const operations = new Map<Operation, Set<string>>();
    for (const name of [type, ...all]) {
      for (const [operation, usages] of this.operationUses.get(name) ?? []) {
        const set = operations.get(operation) ?? new Set();
        for (const usage of usages) set.add(usage);
        operations.set(operation, set);
      }
    }
    return {
      type,
      directDependents: [...(this.dependents.get(type) ?? [])].filter((n) => n !== type).sort(compareStrings),
      allDependents: [...all].sort(compareStrings),
      operations: [...operations]
        .map(([op, usages]) => ({ id: op.id, label: op.label, usages: [...usages].sort(compareStrings) }))
        .sort((a, b) => compareStrings(a.label, b.label)),
    };
  }

  /** Types ordered by the number of operations that depend on them. */
  hotspots(limit = 10): { type: string; operations: number }[] {
    return [...this.index.types.keys()]
      .map((type) => ({ type, operations: this.impactOf(type).operations.length }))
      .filter((entry) => entry.operations > 0)
      .sort((a, b) => b.operations - a.operations || compareStrings(a.type, b.type))
      .slice(0, limit);
  }
}
