import {
  ComparisonError,
  compareDocuments,
  createOperation,
  DependencyGraph,
  globMatch,
  hash64,
  type Policy,
  thresholdsFor,
  validateDocument,
} from '@apicompare/core';
import { lenientPolicy, strictPolicy } from '@apicompare/rules';
import { describe, expect, it } from 'vitest';
import { api, compare, endpoint, enumOf, integer, object, ref, string } from './builders.js';

const rulesOf = (report: ReturnType<typeof compare>) => report.changes.map((c) => c.ruleId);

describe('operations', () => {
  it('reports additions and removals', () => {
    const report = compare(api([endpoint('GET /a')]), api([endpoint('GET /completely/different')]));
    expect(rulesOf(report)).toEqual(['endpoint-removed', 'endpoint-added']);
    expect(report.summary.operations).toEqual({ added: 1, removed: 1, renamed: 0, changed: 0, unchanged: 0 });
  });

  it('is gentler on operations that were deprecated first', () => {
    const report = compare(api([endpoint('GET /a', { deprecated: true })]), api([]));
    expect(report.changes[0]).toMatchObject({ ruleId: 'deprecated-endpoint-removed', severity: 'high' });
    expect(report.changes[0]!.risk.factors).toContainEqual(
      expect.objectContaining({ factor: 'deprecated-first', points: -15 }),
    );
  });

  it('detects a renamed endpoint and compares it with its successor', () => {
    const body = object({ 'id!': string, name: string });
    const report = compare(
      api([endpoint('GET /user/{id}', { output: ref('User') })], { User: body }),
      api([endpoint('GET /users/{id}', { output: ref('User') })], {
        User: object({ 'id!': integer, name: string }),
      }),
    );
    expect(rulesOf(report)).toEqual(['endpoint-renamed', 'type-incompatible']);
    expect(report.changes[0]).toMatchObject({ before: 'GET /user/{id}', after: 'GET /users/{id}' });
  });

  it('does not guess when two candidates are equally plausible', () => {
    const report = compare(
      api([endpoint('GET /items', { output: ref('Item') })], { Item: object({ a: string }) }),
      api(
        [endpoint('GET /item/x', { output: ref('Item') }), endpoint('GET /item/y', { output: ref('Item') })],
        { Item: object({ a: string }) },
      ),
    );
    expect(rulesOf(report)).toContain('endpoint-removed');
    expect(rulesOf(report)).not.toContain('endpoint-renamed');
  });

  it('matches paths regardless of parameter names', () => {
    const at = (name: string) =>
      endpoint(`GET /users/{${name}}`, {
        parameters: [{ name, in: 'path', required: true, deprecated: false, type: string }],
      });
    const report = compare(api([at('id')]), api([at('userId')]));
    expect(rulesOf(report)).toEqual(['path-parameter-renamed']);
  });

  it('accepts numbers where text is transmitted anyway', () => {
    const query = (type: typeof integer) =>
      endpoint('GET /a', {
        parameters: [{ name: 'q', in: 'query', required: false, deprecated: false, type }],
      });
    expect(rulesOf(compare(api([query(integer)]), api([query(string)])))).toEqual(['request-type-widened']);
    expect(rulesOf(compare(api([query(string)]), api([query(integer)])))).toEqual(['request-type-narrowed']);
  });
});

describe('security', () => {
  const secured = (...alternatives: string[][]) =>
    endpoint('GET /a', {
      security: alternatives.map((alt) =>
        alt.map((entry) => {
          const [scheme = '', scopes] = entry.split(':');
          return { scheme, scopes: scopes ? scopes.split(',') : [] };
        }),
      ),
    });
  const verdict = (before: string[][], after: string[][]) =>
    rulesOf(compare(api([secured(...before)]), api([secured(...after)])));

  it.each<[string, string[][], string[][], string[]]>([
    ['authentication introduced', [], [['key']], ['authentication-added']],
    ['authentication dropped', [['key']], [], ['authentication-removed']],
    ['anonymous access added', [['key']], [['key'], []], ['authentication-removed']],
    [
      'method replaced',
      [['key']],
      [['oauth']],
      ['authentication-method-removed', 'authentication-method-added'],
    ],
    ['method added', [['key']], [['key'], ['oauth']], ['authentication-method-added']],
    ['second factor demanded', [['key']], [['key', 'otp']], ['authentication-method-removed']],
    ['scope added', [['oauth:read']], [['oauth:read,write']], ['permissions-added']],
    ['scope removed', [['oauth:read,write']], [['oauth:read']], ['permissions-removed']],
    ['order is irrelevant', [['a'], ['b']], [['b'], ['a']], []],
  ])('%s', (_name, before, after, expected) => {
    expect(verdict(before, after)).toEqual(expected);
  });

  it('recognises a scheme whose key was renamed', () => {
    const scheme = (name: string) => ({
      securitySchemes: [{ name, type: 'apiKey', attributes: [{ name: 'name', value: 'X-Key' }] }],
    });
    const report = compare(api([secured(['a'])], {}, scheme('a')), api([secured(['b'])], {}, scheme('b')));
    expect(rulesOf(report)).toEqual(['security-scheme-renamed']);
  });
});

describe('policies', () => {
  const before = api([
    endpoint('GET /a', { output: enumOf('x') }),
    endpoint('GET /b', { output: enumOf('x') }),
  ]);
  const after = api([
    endpoint('GET /a', { output: enumOf('x', 'y') }),
    endpoint('GET /b', { output: enumOf('x', 'y') }),
  ]);

  it('classifies the same change differently under different policies', () => {
    const levels = (policy: Policy) => compare(before, after, { policy }).summary.compatibility;
    expect(compare(before, after).summary.compatibility.risky).toBe(2);
    expect(levels(strictPolicy).breaking).toBe(2);
    expect(levels(lenientPolicy).compatible).toBe(2);
  });

  it('records who overrode a verdict', () => {
    const [change] = compare(before, after, { policy: strictPolicy }).changes;
    expect(change!.assessments[0]!.overriddenBy).toBe('policy "strict"');
  });

  it('switches rules off, by id or by pattern', () => {
    expect(
      compare(before, after, { policy: { name: 'p', rules: { 'response-enum-*': 'off' } } }).changes,
    ).toEqual([]);
  });

  it('applies custom rules to the changes they match', () => {
    const report = compare(before, after, {
      policy: {
        name: 'p',
        customRules: [
          {
            id: 'frozen',
            match: { operation: 'GET /b' },
            set: { compatibility: 'breaking' },
            reason: 'Frozen API.',
          },
        ],
      },
    });
    expect(report.changes.map((c) => [c.location.label, c.compatibility])).toEqual([
      ['GET /b', 'breaking'],
      ['GET /a', 'risky'],
    ]);
    expect(report.changes[0]!.explanation).toContain('Frozen API.');
  });
});

describe('ignore rules', () => {
  const now = new Date('2026-06-15T12:00:00Z');
  const before = api(
    [
      endpoint('GET /internal/a', { output: ref('T') }),
      endpoint('GET /b', { output: ref('T') }),
      endpoint('GET /gone'),
    ],
    {
      T: object({ 'x!': string }),
    },
  );
  const after = api(
    [endpoint('GET /internal/a', { output: ref('T') }), endpoint('GET /b', { output: ref('T') })],
    {
      T: object({}),
    },
  );

  it('keeps accepted changes visible but does not count them', () => {
    const report = compare(before, after, {
      now,
      ignore: [
        { match: { operation: 'GET /gone' }, reason: 'Never launched' },
        { match: { type: 'T', path: 'x' }, reason: 'Agreed with all clients', approvedBy: 'api-team' },
      ],
    });
    expect(report.passed).toBe(true);
    expect(report.summary).toMatchObject({ total: 0, suppressed: 2 });
    expect(report.risk.score).toBe(0);
    expect(report.changes).toHaveLength(2);
    expect(report.changes[0]!.suppression?.reason).toBeDefined();
  });

  it('points out settings for rules that do not exist', () => {
    const report = compare(before, after, {
      now,
      policy: {
        name: 'custom',
        rules: { 'endpoint-remved': 'risky', 'endpoint-*': 'risky', own: 'off' },
        customRules: [
          { id: 'own', match: { rule: 'nothing-like-it' }, set: { severity: 'low' }, reason: 'x' },
        ],
      },
    });
    expect(report.notices).toEqual([
      expect.stringMatching(/no rule "endpoint-remved".* Did you mean "endpoint-removed"\?$/),
      expect.stringMatching(/no rule "nothing-like-it".*no effect\.$/),
    ]);
  });

  it('does not hide a shared change that also affects operations outside the pattern', () => {
    const report = compare(before, after, {
      now,
      ignore: [{ match: { operation: 'GET /internal/*' }, reason: 'Internal' }],
    });
    expect(report.changes.some((c) => c.suppression)).toBe(false);
    expect(report.notices).toEqual(['Ignore rule 1 ("Internal") does not match any change.']);
  });

  it.each([
    ['2026-06-14', false],
    ['2026-06-15', true],
    ['2026-06-16', true],
    ['not a date', false],
  ])('honours the expiry date %s', (expires, active) => {
    const report = compare(before, after, {
      now,
      ignore: [{ match: { operation: 'GET /gone' }, reason: 'r', expires }],
    });
    expect(report.changes.some((c) => c.suppression)).toBe(active);
    if (!active) expect(report.notices[0]).toContain('expired');
  });

  it('never matches everything through an empty matcher', () => {
    const report = compare(before, after, { now, ignore: [{ match: {}, reason: 'oops' }] });
    expect(report.summary.suppressed).toBe(0);
  });
});

describe('risk', () => {
  it('explains every point', () => {
    const report = compare(api([endpoint('GET /a')]), api([]));
    const [change] = report.changes;
    expect(change!.risk.factors.map((f) => [f.factor, f.points])).toEqual([
      ['classification', 40],
      ['endpoint-removed', 30],
    ]);
    expect(change!.risk.score).toBe(70);
    expect(report.risk).toMatchObject({ score: 70, level: 'high' });
  });

  it('grows with the number of affected operations', () => {
    const many = (count: number, type: Parameters<typeof api>[1]) =>
      api(
        Array.from({ length: count }, (_, i) => endpoint(`GET /r${i}`, { output: ref('T') })),
        type,
      );
    const score = (count: number) =>
      compare(many(count, { T: object({ 'a!': string }) }), many(count, { T: object({}) })).changes[0]!.risk
        .score;
    expect(score(1)).toBeLessThan(score(4));
    expect(score(4)).toBeLessThan(score(32));
    expect(score(64)).toBe(score(500)); // capped
  });

  it('can be reconfigured', () => {
    const report = compare(api([endpoint('GET /a')]), api([]), {
      risk: {
        points: { 'endpoint-removed': 5 },
        factors: [{ id: 'billing', points: 50, reason: 'billing', match: { operation: 'GET /a' } }],
        levels: { critical: 90 },
      },
    });
    expect(report.changes[0]!.risk.score).toBe(95);
    expect(report.risk.level).toBe('critical');
  });

  it('is zero without changes', () => {
    const same = api([endpoint('GET /a')]);
    expect(compare(same, same).risk).toMatchObject({ score: 0, level: 'none', contributions: [] });
  });
});

describe('verdict', () => {
  const before = api([endpoint('GET /a'), endpoint('GET /b', { output: enumOf('x') })]);
  const after = api([endpoint('GET /b', { output: enumOf('x', 'y') })]);

  it('fails on any breaking change by default', () => {
    expect(compare(before, after).violations.map((v) => v.threshold)).toEqual(['maxBreaking']);
  });

  it('honours every kind of threshold', () => {
    const violated = (thresholds: Parameters<typeof compare>[2]) =>
      compare(before, after, thresholds).violations.map((v) => v.threshold);
    expect(violated({ thresholds: thresholdsFor('none') })).toEqual([]);
    expect(violated({ thresholds: thresholdsFor('risky') })).toEqual(['maxBreaking', 'maxRisky']);
    expect(violated({ thresholds: { maxBreaking: 1 } })).toEqual([]);
    expect(violated({ thresholds: { maxBreaking: null } })).toEqual([]);
    expect(violated({ thresholds: { maxBreaking: null, maxRiskScore: 10 } })).toEqual(['maxRiskScore']);
    expect(violated({ thresholds: { maxBreaking: null, failOnSeverity: 'critical' } })).toEqual([
      'failOnSeverity',
    ]);
  });

  it('keeps the limit on breaking changes when only another one is set', () => {
    for (const thresholds of [{ maxRiskScore: 100 }, { maxRisky: 5 }, { failOnSeverity: null }]) {
      expect(compare(before, after, { thresholds }).violations.map((v) => v.threshold)).toEqual([
        'maxBreaking',
      ]);
    }
  });

  it('recommends a version bump and notices an insufficient one', () => {
    const versioned = (from: string, to: string) =>
      compare(
        { ...before, info: { title: '', version: from } },
        { ...after, info: { title: '', version: to } },
      ).version;
    expect(versioned('1.2.0', '2.0.0')).toMatchObject({
      recommended: 'major',
      declared: 'major',
      sufficient: true,
    });
    expect(versioned('1.2.0', '1.3.0')).toMatchObject({
      recommended: 'major',
      declared: 'minor',
      sufficient: false,
    });
    expect(versioned('0.2.0', '0.3.0')).toMatchObject({ recommended: 'minor', sufficient: true });
    expect(versioned('2.0.0', '1.0.0').sufficient).toBe(false);
    expect(versioned('spring', 'summer').declared).toBeUndefined();
  });
});

describe('robustness', () => {
  it('refuses to compare different formats', () => {
    expect(() => compare(api([]), { ...api([]), format: 'graphql' })).toThrow(ComparisonError);
  });

  it('survives names that collide with object internals', () => {
    const hostile = (type: typeof string) =>
      api([endpoint('GET /constructor', { output: ref('__proto__') })], {
        ['__proto__']: string,
      }).operations.length && {
        ...api([endpoint('GET /constructor', { output: ref('__proto__') })]),
        types: [{ name: '__proto__', type: object({ constructor: type, toString: type }) }],
      };
    const [before, after] = [hostile(string), hostile(integer)];
    if (!before || !after) throw new Error('unreachable');
    expect(compare(before, after).changes.map((c) => c.path)).toEqual([
      '__proto__ › constructor',
      '__proto__ › toString',
    ]);
  });

  it('tolerates dangling references and alias cycles', () => {
    const broken = api(
      [endpoint('GET /a', { output: ref('Missing') }), endpoint('GET /b', { output: ref('Loop') })],
      {
        Loop: ref('Loop'),
      },
    );
    expect(compare(broken, broken).changes).toEqual([]);
    expect(validateDocument(broken).map((d) => d.code)).toEqual(['unresolved-reference']);
  });

  it('falls back to a review when no rule covers a change', () => {
    const report = compareDocuments(api([endpoint('GET /a')]), api([]), { rules: [] });
    expect(report.changes[0]).toMatchObject({ ruleId: 'unclassified-change', compatibility: 'risky' });
  });

  it('lets detectors contribute changes of their own', () => {
    const report = compare(api([]), api([]), {
      detectors: [
        {
          id: 'acme',
          detect: () => [
            {
              code: 'acme.custom',
              location: { scope: 'api', owner: 'api', label: 'API', path: [] },
              details: { title: 'Something happened' },
              sources: {},
            },
          ],
        },
      ],
    });
    expect(report.changes[0]).toMatchObject({ code: 'acme.custom', title: 'Something happened' });
  });
});

describe('dependency graph', () => {
  const document = api(
    [
      endpoint('GET /a', { output: ref('A') }),
      endpoint('POST /b', { input: ref('B') }),
      createOperation({ id: 'c', kind: 'rpc', label: 'c' }),
    ],
    { A: object({ b: ref('B') }), B: object({ c: ref('C'), self: ref('B') }), C: string, Unused: string },
  );
  const graph = new DependencyGraph(document);

  it('finds direct and transitive dependents', () => {
    expect(graph.impactOf('C')).toEqual({
      type: 'C',
      directDependents: ['B'],
      allDependents: ['A', 'B'],
      operations: [
        { id: 'GET /a', label: 'GET /a', usages: ['response 200'] },
        { id: 'POST /b', label: 'POST /b', usages: ['request'] },
      ],
    });
    expect(() => graph.impactOf('Nope')).toThrow('Unknown type');
  });

  it('ranks types by reach', () => {
    expect(graph.hotspots().map((h) => h.type)).toEqual(['B', 'C', 'A']);
  });
});

describe('utilities', () => {
  it.each<[string, string, boolean]>([
    ['GET /users/*', 'GET /users/{id}', true],
    ['GET /users/*', 'GET /users/{id}/posts', false],
    ['GET /users/**', 'GET /users/{id}/posts', true],
    ['* /users/{id}', 'DELETE /users/{id}', true],
    ['{GET,PUT} /a', 'PUT /a', true],
    ['{GET,PUT} /a', 'POST /a', false],
    ['/a/**/b', '/a/b', true],
    ['a.b', 'axb', false],
  ])('globMatch(%s, %s) is %s', (pattern, value, expected) => {
    expect(globMatch(pattern, value)).toBe(expected);
  });

  it('hashes to stable values', () => {
    expect(hash64('apicompare')).toBe(hash64('apicompare'));
    expect(hash64('a')).not.toBe(hash64('b'));
    expect(hash64('')).toMatch(/^[0-9a-f]{16}$/);
  });
});
