import {
  compareStrings,
  type Diagnostic,
  type JsonValue,
  type ParseContext,
  SpecParseError,
  type SpecSource,
} from '@apicompare/core';
import { isMap, isScalar, isSeq, LineCounter, parseDocument as parseYamlDocument } from 'yaml';

export type JsonObject = { [key: string]: unknown };

/** Nesting beyond this is treated as malformed. It also bounds every recursive walk over the document. */
const MAX_DEPTH = 256;
const MAX_DOCUMENTS = 1000;

export const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Own-property access: `constructor` and `__proto__` are ordinary names in a specification. */
export function get(object: unknown, key: string): unknown {
  return isObject(object) && Object.hasOwn(object, key) ? object[key] : undefined;
}

export function getString(object: unknown, key: string): string | undefined {
  const value = get(object, key);
  return typeof value === 'string' ? value : undefined;
}

export function entries(value: unknown): [string, unknown][] {
  return isObject(value) ? Object.entries(value) : [];
}

export function parseText(source: SpecSource): unknown {
  const { content, uri } = source;
  if (content.trim() === '') throw new SpecParseError(`${uri ?? 'The document'} is empty.`, [], uri);
  let value: unknown;
  // JSON.parse is an order of magnitude faster than a YAML parser and JSON is the common case for large files.
  if (/^\uFEFF?\s*[{[]/.test(content)) {
    try {
      value = JSON.parse(content.replace(/^\uFEFF/, ''));
    } catch {
      value = parseYaml(source); // YAML flow syntax also starts with a brace; its errors carry a line number.
    }
  } else {
    value = parseYaml(source);
  }
  assertDepth(value, uri);
  return value;
}

function parseYaml({ content, uri }: SpecSource): unknown {
  const lineCounter = new LineCounter();
  let document: ReturnType<typeof parseYamlDocument>;
  try {
    document = parseYamlDocument(content, { lineCounter, merge: true, logLevel: 'silent' });
  } catch (error) {
    throw new SpecParseError(
      `${uri ?? 'The document'} is not valid YAML or JSON: ${(error as Error).message}`,
      [],
      uri,
    );
  }
  if (document.errors.length > 0) {
    const diagnostics: Diagnostic[] = document.errors.map((e) => ({
      severity: 'error',
      code: 'syntax',
      message: e.message.split('\n')[0]!.replace(/ at line \d+, column \d+:?$/, ''),
      line: lineCounter.linePos(e.pos[0]).line,
    }));
    throw new SpecParseError(
      `${uri ?? 'The document'} is not valid YAML or JSON: ${diagnostics[0]!.message} (line ${diagnostics[0]!.line})`,
      diagnostics,
      uri,
    );
  }
  try {
    return document.toJS({ maxAliasCount: 1000 });
  } catch (error) {
    throw new SpecParseError(
      `${uri ?? 'The document'} cannot be expanded: ${(error as Error).message}`,
      [],
      uri,
    );
  }
}

function assertDepth(value: unknown, uri: string | undefined): void {
  const stack: [unknown, number][] = [[value, 0]];
  while (stack.length > 0) {
    const [current, depth] = stack.pop()!;
    if (typeof current !== 'object' || current === null) continue;
    if (depth > MAX_DEPTH) {
      throw new SpecParseError(
        `${uri ?? 'The document'} is nested deeper than ${MAX_DEPTH} levels.`,
        [],
        uri,
      );
    }
    for (const child of Object.values(current)) stack.push([child, depth + 1]);
  }
}

// --- Pointers and positions ---------------------------------------------------------------------------------

export function pointer(base: string, ...segments: (string | number)[]): string {
  return base + segments.map((s) => `/${String(s).replaceAll('~', '~0').replaceAll('/', '~1')}`).join('');
}

export function parsePointer(text: string): string[] {
  return text
    .split('/')
    .slice(1)
    .map((s) => s.replaceAll('~1', '/').replaceAll('~0', '~'));
}

/** Line of the element a pointer refers to, or of its closest existing ancestor. Accepts JSON and YAML. */
export function createLocator(
  content: string,
): (pointer: string) => { line: number; column: number } | undefined {
  const lineCounter = new LineCounter();
  let root: unknown;
  try {
    root = parseYamlDocument(content, { lineCounter, logLevel: 'silent' }).contents;
  } catch {
    return () => undefined;
  }
  return (target) => {
    let node = root;
    let offset = 0;
    for (const segment of parsePointer(target)) {
      if (isMap(node)) {
        const pair = node.items.find(
          (item) => String(isScalar(item.key) ? item.key.value : item.key) === segment,
        );
        if (!pair) break;
        offset = (pair.key as { range?: [number, number, number] } | null)?.range?.[0] ?? offset;
        node = pair.value;
      } else if (isSeq(node)) {
        const item = node.items[Number(segment)];
        if (item === undefined) break;
        offset = (item as { range?: [number, number, number] }).range?.[0] ?? offset;
        node = item;
      } else {
        break;
      }
    }
    const { line, col } = lineCounter.linePos(offset);
    return line > 0 ? { line, column: col } : undefined;
  };
}

// --- Documents and references -------------------------------------------------------------------------------

export interface Position {
  /** Empty for the entry document, otherwise its URI relative to the entry document. */
  uri: string;
  pointer: string;
}

export interface Resolved extends Position {
  value: unknown;
}

interface LoadedDocument {
  value: unknown;
  /** `$anchor` and `$id` values mapped to pointers. */
  anchors: Map<string, string>;
}

const isAbsolute = (uri: string): boolean => /^[a-z][a-z0-9+.-]*:/i.test(uri) || uri.startsWith('/');

/** Resolves a relative URI against the URI of the document that contains it. */
export function resolveUri(base: string, reference: string): string {
  if (isAbsolute(reference)) return reference;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(base)) return new URL(reference, base).href;
  const absolute = base.startsWith('/');
  const segments = base.split('/').slice(absolute ? 1 : 0, -1);
  for (const segment of reference.split('/')) {
    if (segment === '..') {
      if (segments.length > 0 && segments.at(-1) !== '..') segments.pop();
      else if (!absolute) segments.push(segment);
    } else if (segment !== '.' && segment !== '') segments.push(segment);
  }
  return (absolute ? '/' : '') + segments.join('/');
}

/** The entry document together with every document it references, loaded up front so that the rest is synchronous. */
export class DocumentSet {
  private readonly documents = new Map<string, LoadedDocument>();
  readonly diagnostics: Diagnostic[] = [];

  private constructor(private readonly entryUri: string) {}

  static async load(source: SpecSource, context: ParseContext): Promise<DocumentSet> {
    const set = new DocumentSet(source.uri ?? '');
    set.add('', parseText(source));
    const queue = [''];
    const attempted = new Set<string>(['']);
    while (queue.length > 0) {
      const uri = queue.shift()!;
      for (const { target, at } of externalReferences(set.documents.get(uri)!.value)) {
        const resolved = set.normalise(uri, target);
        if (attempted.has(resolved) || set.hasId(uri, target)) continue;
        attempted.add(resolved);
        const where = { pointer: `${uri}#${at}` };
        if (!context.loadExternal) {
          set.diagnostics.push({
            severity: 'error',
            code: 'external-reference',
            message: `External reference "${target}" cannot be loaded here.`,
            ...where,
          });
          continue;
        }
        if (attempted.size > MAX_DOCUMENTS) {
          throw new SpecParseError(
            `The specification refers to more than ${MAX_DOCUMENTS} documents.`,
            [],
            source.uri,
          );
        }
        try {
          const loaded = await context.loadExternal(resolved);
          set.add(resolved, parseText({ ...loaded, uri: resolved }));
          queue.push(resolved);
        } catch (error) {
          set.diagnostics.push({
            severity: 'error',
            code: 'external-reference',
            message: `External reference "${target}" could not be loaded: ${(error as Error).message}`,
            ...where,
          });
        }
      }
    }
    return set;
  }

  get root(): unknown {
    return this.documents.get('')!.value;
  }

  /** Looks up a `$ref` found in the document `uri`. */
  resolve(uri: string, reference: string): Resolved | undefined {
    const [target = '', fragment = ''] = reference.split('#', 2);
    let documentUri = uri;
    if (target !== '') {
      const embedded = this.documents.get(uri)?.anchors.get(target);
      if (embedded !== undefined && fragment === '') return this.at(uri, embedded);
      documentUri = this.normalise(uri, target);
    }
    const document = this.documents.get(documentUri);
    if (!document) return undefined;
    const decoded = safeDecode(fragment);
    if (decoded !== '' && !decoded.startsWith('/')) {
      const anchored = document.anchors.get(`#${decoded}`);
      return anchored === undefined ? undefined : this.at(documentUri, anchored);
    }
    return this.at(documentUri, decoded);
  }

  /** Follows `$ref` chains for structures that are not schemas, such as parameters or responses. */
  dereference(value: unknown, at: Position): Resolved | undefined {
    let current: Resolved = { ...at, value };
    const seen = new Set<string>();
    for (
      let ref = getString(current.value, '$ref');
      ref !== undefined;
      ref = getString(current.value, '$ref')
    ) {
      const key = `${current.uri}|${ref}`;
      const next = seen.has(key) ? undefined : this.resolve(current.uri, ref);
      if (!next) {
        this.unresolved(ref, current);
        return undefined;
      }
      seen.add(key);
      current = next;
    }
    return current;
  }

  unresolved(reference: string, at: Position): void {
    const position = `${at.uri}#${at.pointer}`;
    if (this.diagnostics.some((d) => d.pointer === position)) return;
    this.diagnostics.push({
      severity: 'error',
      code: 'unresolved-reference',
      message: `Reference "${reference}" cannot be resolved.`,
      pointer: position,
    });
  }

  private add(uri: string, value: unknown): void {
    this.documents.set(uri, { value, anchors: collectAnchors(value) });
  }

  private at(uri: string, target: string): Resolved | undefined {
    let value = this.documents.get(uri)?.value;
    for (const segment of parsePointer(target)) {
      if (Array.isArray(value)) value = value[Number(segment)];
      else value = get(value, segment);
      if (value === undefined) return undefined;
    }
    return { uri, pointer: target, value };
  }

  /** URIs are kept relative to the entry document so that results do not depend on the working directory. */
  private normalise(from: string, target: string): string {
    const base = from === '' ? this.entryUri : from;
    const resolved = resolveUri(base, safeDecode(target));
    return resolved === this.entryUri ? '' : resolved;
  }

  private hasId(uri: string, target: string): boolean {
    return this.documents.get(uri)?.anchors.has(target) ?? false;
  }
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Keys whose content is sample data rather than specification. */
const DATA_KEYS = new Set(['example', 'examples', 'default', 'enum', 'const']);

function walk(root: unknown, visit: (node: JsonObject, at: string) => void): void {
  const stack: { value: unknown; at: string; isNameMap: boolean }[] = [
    { value: root, at: '', isNameMap: false },
  ];
  while (stack.length > 0) {
    const { value, at, isNameMap } = stack.pop()!;
    if (Array.isArray(value)) {
      value.forEach((item, i) => stack.push({ value: item, at: pointer(at, i), isNameMap: false }));
    } else if (isObject(value)) {
      if (!isNameMap) visit(value, at);
      for (const [key, child] of Object.entries(value)) {
        // Below `properties` the keys are user-chosen names, so `example` is just another property there.
        if (!isNameMap && DATA_KEYS.has(key)) continue;
        stack.push({ value: child, at: pointer(at, key), isNameMap: !isNameMap && key === 'properties' });
      }
    }
  }
}

function externalReferences(root: unknown): { target: string; at: string }[] {
  const found: { target: string; at: string }[] = [];
  walk(root, (node, at) => {
    const ref = getString(node, '$ref');
    const target = ref?.split('#', 1)[0];
    if (target) found.push({ target, at });
  });
  return found.sort((a, b) => compareStrings(a.at, b.at));
}

function collectAnchors(root: unknown): Map<string, string> {
  const anchors = new Map<string, string>();
  walk(root, (node, at) => {
    for (const key of ['$anchor', '$dynamicAnchor']) {
      const anchor = getString(node, key);
      if (anchor) anchors.set(`#${anchor}`, at);
    }
    const id = getString(node, '$id') ?? getString(node, 'id');
    if (id && at !== '' && (id.startsWith('#') || isAbsolute(id) || id.includes('.json')))
      anchors.set(id, at);
  });
  return anchors;
}

export function toJsonValue(value: unknown): JsonValue {
  return value === undefined ? null : (value as JsonValue);
}
