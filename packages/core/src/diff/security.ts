import type { ChangeLocation } from '../facts.js';
import type { JsonValue, Operation, SecurityAlternative, SecurityScheme } from '../ir.js';
import { canonicalJson, compareStrings, jsonEquals } from '../util.js';
import type { DiffContext } from './context.js';

export function describeAlternative(alternative: SecurityAlternative): string {
  if (alternative.length === 0) return 'anonymous';
  return [...alternative]
    .sort((a, b) => compareStrings(a.scheme, b.scheme))
    .map((r) =>
      r.scopes.length ? `${r.scheme}(${[...r.scopes].sort(compareStrings).join(', ')})` : r.scheme,
    )
    .join(' + ');
}

const describeAll = (alternatives: SecurityAlternative[]): JsonValue =>
  alternatives.length === 0 ? 'public' : alternatives.map(describeAlternative).join(' or ');

/** Credentials that satisfied `granted` also satisfy `demanded`. */
function satisfies(granted: SecurityAlternative, demanded: SecurityAlternative): boolean {
  return demanded.every((need) =>
    granted.some((have) => have.scheme === need.scheme && need.scopes.every((s) => have.scopes.includes(s))),
  );
}

const sameSchemes = (a: SecurityAlternative, b: SecurityAlternative): boolean =>
  a.length === b.length && a.every((r) => b.some((o) => o.scheme === r.scheme));

const isPublic = (alternatives: SecurityAlternative[]): boolean =>
  alternatives.length === 0 || alternatives.some((a) => a.length === 0);

/**
 * Compares authentication requirements by asking, for every credential set a client could be using today,
 * whether it is still accepted.
 */
export function compareSecurity(
  ctx: DiffContext,
  before: Operation,
  after: Operation,
  location: ChangeLocation,
  node: number,
): void {
  const at = { location: { ...location, section: 'security' as const }, node };
  const aliases = schemeAliases(ctx);
  const beforeSecurity = before.security.map((alternative) =>
    alternative.map((r) => ({ ...r, scheme: aliases.get(r.scheme) ?? r.scheme })),
  );
  const wasPublic = isPublic(beforeSecurity);
  const nowPublic = isPublic(after.security);
  if (wasPublic !== nowPublic) {
    ctx.emit(nowPublic ? 'security.removed' : 'security.added', at, {
      before: describeAll(beforeSecurity),
      after: describeAll(after.security),
      old: before,
      new: after,
    });
    return;
  }
  // While anonymous access is accepted, changes to the optional alternatives cannot lock anybody out.
  const explained = new Set<SecurityAlternative>();
  for (const alternative of beforeSecurity) {
    if (alternative.length === 0) continue;
    if (after.security.some((candidate) => candidate.length > 0 && satisfies(alternative, candidate)))
      continue;
    const rescoped = after.security.find((candidate) => sameSchemes(alternative, candidate));
    if (rescoped) {
      explained.add(rescoped);
      const added = scopesMissingFrom(alternative, rescoped);
      ctx.emit('security.scopes.added', at, {
        before: describeAlternative(alternative),
        after: describeAlternative(rescoped),
        details: { scopes: added, optional: nowPublic },
        old: before,
        new: after,
      });
    } else {
      ctx.emit('security.alternative.removed', at, {
        before: describeAlternative(alternative),
        after: describeAll(after.security),
        details: { optional: nowPublic },
        old: before,
        new: after,
      });
    }
  }
  for (const alternative of after.security) {
    if (alternative.length === 0 || explained.has(alternative)) continue;
    if (beforeSecurity.some((candidate) => candidate.length > 0 && satisfies(alternative, candidate)))
      continue;
    const previous = beforeSecurity.find((candidate) => sameSchemes(alternative, candidate));
    if (previous) {
      ctx.emit('security.scopes.removed', at, {
        before: describeAlternative(previous),
        after: describeAlternative(alternative),
        details: { scopes: scopesMissingFrom(alternative, previous) },
        old: before,
        new: after,
      });
    } else {
      ctx.emit('security.alternative.added', at, {
        before: describeAll(beforeSecurity),
        after: describeAlternative(alternative),
        old: before,
        new: after,
      });
    }
  }
}

function scopesMissingFrom(have: SecurityAlternative, need: SecurityAlternative): string[] {
  return need
    .flatMap((r) => {
      const granted = have.find((h) => h.scheme === r.scheme)?.scopes ?? [];
      return r.scopes.filter((s) => !granted.includes(s));
    })
    .sort(compareStrings);
}

const aliasCache = new WeakMap<DiffContext, Map<string, string>>();

/** Schemes whose key changed while their definition did not. The key never reaches the wire. */
function schemeAliases(ctx: DiffContext): Map<string, string> {
  let aliases = aliasCache.get(ctx);
  if (aliases) return aliases;
  aliases = new Map();
  const definition = (s: SecurityScheme): string =>
    canonicalJson([s.type, [...s.attributes].sort((a, b) => compareStrings(a.name, b.name))]);
  const [oldSchemes, newSchemes] = [ctx.old.document.securitySchemes, ctx.new.document.securitySchemes];
  const gone = oldSchemes.filter((s) => !newSchemes.some((n) => n.name === s.name));
  const fresh = newSchemes.filter((s) => !oldSchemes.some((o) => o.name === s.name));
  for (const scheme of gone) {
    const rivals = gone.filter((s) => definition(s) === definition(scheme));
    const matches = fresh.filter((s) => definition(s) === definition(scheme));
    if (rivals.length === 1 && matches.length === 1) aliases.set(scheme.name, matches[0]!.name);
  }
  aliasCache.set(ctx, aliases);
  return aliases;
}

/** Changes to how a scheme works. They affect every operation that accepts it. */
export function compareSecuritySchemes(ctx: DiffContext): void {
  const oldSchemes = new Map(ctx.old.document.securitySchemes.map((s) => [s.name, s]));
  const newSchemes = new Map(ctx.new.document.securitySchemes.map((s) => [s.name, s]));
  const locate = (scheme: SecurityScheme): ChangeLocation => ({
    scope: 'api',
    owner: 'api',
    label: 'API',
    section: 'security-scheme',
    name: scheme.name,
    path: [],
  });
  const usersOf = (scheme: string): number[] =>
    ctx.old.document.operations
      .filter((op) => op.security.some((alt) => alt.some((r) => r.scheme === scheme)))
      .map((op) => ctx.node({ kind: 'operation', operation: op.id, usage: 'security', direction: 'input' }));

  const aliases = schemeAliases(ctx);
  const renamed = new Set(aliases.values());
  for (const [name, before] of oldSchemes) {
    const after = newSchemes.get(name);
    const alias = aliases.get(name);
    if (alias !== undefined) {
      const target = newSchemes.get(alias)!;
      const data = { before: name, after: alias, old: before, new: target };
      ctx.emit('security-scheme.renamed', { location: locate(before) }, data);
      continue;
    }
    if (!after) {
      ctx.emit('security-scheme.removed', { location: locate(before) }, { before: before.type, old: before });
      continue;
    }
    const oldAttributes = new Map([
      ['type', before.type as JsonValue],
      ...before.attributes.map((a) => [a.name, a.value] as const),
    ]);
    const newAttributes = new Map([
      ['type', after.type as JsonValue],
      ...after.attributes.map((a) => [a.name, a.value] as const),
    ]);
    for (const attribute of [...new Set([...oldAttributes.keys(), ...newAttributes.keys()])].sort(
      compareStrings,
    )) {
      const from = oldAttributes.get(attribute);
      const to = newAttributes.get(attribute);
      if (jsonEquals(from, to)) continue;
      const data = {
        before: from ?? null,
        after: to ?? null,
        details: { scheme: name, attribute },
        old: before,
        new: after,
      };
      const users = usersOf(name);
      if (users.length === 0) ctx.emit('security-scheme.changed', { location: locate(after) }, data);
      for (const node of users) ctx.emit('security-scheme.changed', { location: locate(after), node }, data);
    }
  }
  for (const [name, after] of newSchemes) {
    if (!oldSchemes.has(name) && !renamed.has(name)) {
      ctx.emit('security-scheme.added', { location: locate(after) }, { after: after.type, new: after });
    }
  }
}
