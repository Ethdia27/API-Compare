import type { ApiDocument, NamedType, Operation, TypeNode } from './ir.js';
import { compareStrings } from './util.js';

/** Constant-time lookups over a document. */
export class DocumentIndex {
  readonly types = new Map<string, NamedType>();
  readonly operations = new Map<string, Operation>();
  /** Interface name -> types that implement it. */
  readonly implementers = new Map<string, string[]>();

  constructor(readonly document: ApiDocument) {
    for (const type of document.types) {
      if (!this.types.has(type.name)) this.types.set(type.name, type);
      if (type.type.kind !== 'object') continue;
      for (const name of type.type.implements ?? []) {
        const names = this.implementers.get(name);
        if (names) names.push(type.name);
        else this.implementers.set(name, [type.name]);
      }
    }
    for (const op of document.operations) if (!this.operations.has(op.id)) this.operations.set(op.id, op);
  }

  /**
   * Follows references until a structural node is reached. Nullability found along the way is accumulated.
   * Returns `undefined` for dangling references and for alias cycles.
   */
  resolve(node: TypeNode): { node: Exclude<TypeNode, { kind: 'ref' }>; nullable: boolean } | undefined {
    let nullable = node.nullable === true;
    let current = node;
    const seen = new Set<string>();
    while (current.kind === 'ref') {
      if (seen.has(current.name)) return undefined;
      seen.add(current.name);
      const target = this.types.get(current.name);
      if (!target) return undefined;
      current = target.type;
      nullable ||= current.nullable === true;
    }
    return { node: current, nullable };
  }

  /** Whether `null` is a valid value of the type. */
  acceptsNull(node: TypeNode, seen: Set<string> = new Set()): boolean {
    if (node.nullable || node.kind === 'any') return true;
    switch (node.kind) {
      case 'ref': {
        if (seen.has(node.name)) return false;
        const target = this.types.get(node.name);
        return target !== undefined && this.acceptsNull(target.type, new Set(seen).add(node.name));
      }
      case 'union':
        return node.variants.some((v) => this.acceptsNull(v, seen));
      case 'intersection':
        return node.members.length > 0 && node.members.every((m) => this.acceptsNull(m, seen));
      default:
        return false;
    }
  }
}

/** Visits every direct child type of a node. */
export function forEachChildType(node: TypeNode, visit: (child: TypeNode, edge: string) => void): void {
  switch (node.kind) {
    case 'object':
      for (const property of node.properties) {
        visit(property.type, property.name);
        for (const arg of property.arguments ?? []) visit(arg.type, `${property.name}(${arg.name})`);
      }
      if (typeof node.additional === 'object') visit(node.additional, '{*}');
      if (node.keys) visit(node.keys, '{key}');
      break;
    case 'array':
      node.prefix?.forEach((item, i) => visit(item, `[${i}]`));
      visit(node.items, '[]');
      break;
    case 'union':
      node.variants.forEach((v, i) => visit(v, `<${i}>`));
      break;
    case 'intersection':
      node.members.forEach((m, i) => visit(m, `&${i}`));
      break;
  }
}

/** Names of all types referenced anywhere inside a node, without following them. */
export function collectReferences(node: TypeNode, into: Set<string> = new Set()): Set<string> {
  if (node.kind === 'ref') into.add(node.name);
  if (node.kind === 'object') for (const name of node.composedOf ?? []) into.add(name);
  forEachChildType(node, (child) => collectReferences(child, into));
  return into;
}

/** Short type notation for messages: `string(uuid)[]`, `User | null`, `{ id, name }`. */
export function typeLabel(node: TypeNode): string {
  const base = baseLabel(node);
  if (!node.nullable || base === 'any') return base;
  return base === 'never' ? 'null' : `${base} | null`;
}

function baseLabel(node: TypeNode): string {
  switch (node.kind) {
    case 'any':
    case 'never':
      return node.kind;
    case 'ref':
      return node.name;
    case 'scalar': {
      const name = node.name ?? node.encoding ?? node.scalar;
      return node.format && !node.encoding ? `${name}(${node.format})` : name;
    }
    case 'enum': {
      const values = node.values.map((v) =>
        typeof v.value === 'string' ? v.value : JSON.stringify(v.value),
      );
      return `enum(${abbreviate(values)})`;
    }
    case 'array': {
      const inner = typeLabel(node.items);
      return inner.includes(' ') ? `(${inner})[]` : `${inner}[]`;
    }
    case 'object': {
      if (node.properties.length === 0) {
        return typeof node.additional === 'object' ? `map<${typeLabel(node.additional)}>` : 'object';
      }
      return `{ ${abbreviate(node.properties.map((p) => p.name))} }`;
    }
    case 'union':
      return node.variants.map(typeLabel).sort(compareStrings).join(' | ');
    case 'intersection':
      return node.members.map(typeLabel).sort(compareStrings).join(' & ');
  }
}

/** Sorted, because labels end up in fingerprints and must not depend on the order of the source document. */
function abbreviate(names: string[]): string {
  const shown = [...names].sort(compareStrings).slice(0, 4);
  return shown.join(', ') + (names.length > shown.length ? ', …' : '');
}
