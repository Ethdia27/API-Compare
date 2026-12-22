import type { JsonValue } from './ir.js';

/** Code-unit comparison. Never use `localeCompare` in the engine: its result depends on the host's ICU data. */
export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** JSON with object keys sorted, so that equal values always serialise to equal strings. */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => compareStrings(a, b))
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
  return `{${entries.join(',')}}`;
}

export function jsonEquals(a: unknown, b: unknown): boolean {
  return a === b || canonicalJson(a) === canonicalJson(b);
}

/**
 * 64-bit non-cryptographic hash rendered as 16 hex digits. Written in plain arithmetic so that the engine has
 * no dependency on Node.js and gives identical fingerprints in a browser.
 */
export function hash64(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

const globCache = new Map<string, RegExp>();

/**
 * Glob matching for operation labels, type names and paths. `*` stays within one `/` segment, `**` crosses
 * segments, `?` is a single character and `{a,b}` is an alternation. Because API paths contain literal braces
 * (`/users/{id}`), a brace group without a comma is matched literally.
 */
export function globMatch(pattern: string, value: string): boolean {
  let regex = globCache.get(pattern);
  if (!regex) {
    regex = globToRegExp(pattern);
    if (globCache.size > 5000) globCache.clear();
    globCache.set(pattern, regex);
  }
  return regex.test(value);
}

export function globToRegExp(pattern: string): RegExp {
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        while (pattern[i + 1] === '*') i++;
        if (pattern[i + 1] === '/') {
          // `a/**/b` also matches `a/b`.
          i++;
          out += '(?:.*/)?';
        } else {
          out += '.*';
        }
      } else {
        out += '[^/]*';
      }
    } else if (c === '?') {
      out += '[^/]';
    } else if (c === '{') {
      const end = pattern.indexOf('}', i);
      const body = end === -1 ? '' : pattern.slice(i + 1, end);
      if (body.includes(',')) {
        out += `(?:${body.split(',').map(escapeAndStar).join('|')})`;
        i = end;
      } else {
        out += '\\{';
      }
    } else {
      out += escapeRegExp(c);
    }
  }
  return new RegExp(`^${out}$`, 's');
}

function escapeAndStar(text: string): string {
  return text.split('*').map(escapeRegExp).join('[^/]*');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
}

/** Short, single-line rendering of a JSON value for messages. */
export function formatValue(value: JsonValue | undefined, max = 60): string {
  if (value === undefined) return 'none';
  const text = typeof value === 'string' ? `"${value}"` : canonicalJson(value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
