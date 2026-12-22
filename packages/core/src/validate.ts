import { forEachChildType } from './document-index.js';
import { type ApiDocument, type Diagnostic, IR_VERSION, type TypeNode } from './ir.js';

/**
 * Checks the invariants the engine relies on: a supported IR version, unique names and resolvable references.
 * Adapters run it on their output; plugin authors should too.
 */
export function validateDocument(document: ApiDocument): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const report = (code: string, message: string, pointer?: string): void => {
    diagnostics.push({ severity: 'error', code, message, ...(pointer !== undefined && { pointer }) });
  };
  if (document.irVersion !== IR_VERSION) {
    report('ir-version', `Unsupported IR version ${document.irVersion}; expected ${IR_VERSION}.`);
  }
  const types = new Set<string>();
  for (const { name, source } of document.types) {
    if (types.has(name)) report('duplicate-type', `Type "${name}" is defined more than once.`, source);
    types.add(name);
  }
  const reported = new Set<string>();
  const check = (node: TypeNode, where: string): void => {
    if (node.kind === 'ref' && !types.has(node.name) && !reported.has(node.name)) {
      reported.add(node.name);
      report('unresolved-reference', `${where} refers to "${node.name}", which is not defined.`, node.source);
    }
    forEachChildType(node, (child) => check(child, where));
  };
  for (const { name, type } of document.types) check(type, `Type "${name}"`);
  const operations = new Set<string>();
  for (const operation of document.operations) {
    if (operations.has(operation.id)) {
      report(
        'duplicate-operation',
        `Operation "${operation.id}" is defined more than once.`,
        operation.source,
      );
    }
    operations.add(operation.id);
    for (const p of operation.parameters) check(p.type, operation.label);
    for (const c of operation.request?.content ?? []) check(c.type, operation.label);
    for (const r of operation.responses) {
      for (const c of r.content) check(c.type, operation.label);
      for (const h of r.headers) check(h.type, operation.label);
    }
  }
  return diagnostics;
}
