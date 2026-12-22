import {
  type ComparisonReport,
  combineReports,
  compareDocuments,
  createDocument,
  createOperation,
  type TypeNode,
} from '@apicompare/core';
import {
  renderHtml,
  renderJUnit,
  renderMarkdown,
  renderReport,
  renderSarif,
  renderText,
} from '@apicompare/reporters';
import { defaultRules } from '@apicompare/rules';
import { describe, expect, it } from 'vitest';

const string: TypeNode = { kind: 'scalar', scalar: 'string' };

function documentWith(names: string[], { title = 'Shop', version = '1.0.0', operations = 1 } = {}) {
  const document = createDocument({ format: 'openapi', formatVersion: '3.1.0', info: { title, version } });
  document.types.push({
    name: 'Item',
    type: {
      kind: 'object',
      properties: names.map((name) => ({ name, type: string, required: true })),
      additional: true,
    },
  });
  for (let i = 0; i < operations; i++) {
    const operation = createOperation({ id: `GET /items/${i}`, label: `GET /items/${i}`, kind: 'http' });
    operation.responses.push({
      status: '200',
      outcome: 'success',
      content: [{ mediaType: 'application/json', type: { kind: 'ref', name: 'Item' } }],
      headers: [],
    });
    document.operations.push(operation);
  }
  return document;
}

function compare(
  oldNames: string[],
  newNames: string[],
  options = {},
  compareOptions = {},
): ComparisonReport {
  return compareDocuments(documentWith(oldNames, options), documentWith(newNames, options), {
    rules: defaultRules,
    ...compareOptions,
  });
}

const HOSTILE = '</script><script>alert(1)</script> `|" & @team [x](javascript:1) \u001b[31m';

describe('text', () => {
  it('states the change, its effect, the reach and the verdict', () => {
    const text = renderText(compare(['id', 'name'], ['id'], { operations: 5 }));
    expect(text).toContain('Breaking (1)');
    expect(text).toContain('Field name was removed');
    expect(text).toContain('affects GET /items/0, GET /items/1, GET /items/2 and 2 more');
    expect(text).toContain('FAILED 1 breaking change found, none allowed.');
  });

  it('says so when nothing changed', () => {
    const text = renderText(compare(['id'], ['id']));
    expect(text).toContain('No changes');
    expect(text).toContain('PASSED');
  });

  it('removes control characters that a specification could use to manipulate the terminal', () => {
    const text = renderText(compare(['id', HOSTILE], ['id'], { title: HOSTILE }), { verbose: true });
    expect(text).not.toContain('\u001b');
  });

  it('explains risk points on request', () => {
    const text = renderText(compare(['id', 'name'], ['id']), { verbose: true });
    expect(text.replace(/\s+/g, ' ')).toMatch(
      /risk 45 = \+30 breaking change of high severity, \+15 a field/,
    );
  });
});

describe('html', () => {
  it('escapes everything that comes from the specification', () => {
    const html = renderHtml(compare(['id', HOSTILE], ['id'], { title: HOSTILE }));
    expect(html).not.toContain('<script>alert');
    expect(html.match(/<script>/g)).toHaveLength(1);
    expect(html).toContain('&lt;script&gt;alert(1)');
  });

  it('loads nothing from elsewhere', () => {
    const html = renderHtml(compare(['id', 'name'], ['id']));
    expect(html).not.toMatch(/(?:src|href)="(?!#)/);
    expect(html).toContain("default-src 'none'");
  });

  it('is reproducible, and carries a date only when given one', () => {
    const report = compare(['id', 'name'], ['id']);
    expect(renderHtml(report)).toBe(renderHtml(report));
    expect(renderHtml(report)).not.toContain('<time');
    expect(renderHtml(report, { generatedAt: new Date(0) })).toContain('1970-01-01T00:00:00.000Z');
  });

  it('gives anchors that stay unique across services', () => {
    const report = compare(['id', 'name'], ['id']);
    const html = renderHtml(
      combineReports([
        { name: 'a', status: 'compared', report },
        { name: 'b', status: 'compared', report },
      ]),
    );
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('markdown', () => {
  it('neutralises markup, mentions and links from the specification', () => {
    const markdown = renderMarkdown(compare(['id', HOSTILE], ['id'], { title: HOSTILE }));
    // Inside a code span nothing is interpreted, so only the text around the spans matters.
    const outside = markdown.replace(/`[^`\n]*`/g, '');
    expect(outside).not.toMatch(/<script>|@team|\]\(javascript|alert/);
    expect(markdown).not.toContain('\u001b');
    for (const row of markdown.split('\n').filter((l) => l.startsWith('| **'))) {
      expect(row.replace(/\\\|/g, '').match(/\|/g)).toHaveLength(3);
    }
  });

  it('stays below the length limit and keeps the totals', () => {
    const names = Array.from({ length: 3000 }, (_, i) => `field_${i}`);
    const markdown = renderMarkdown(compare(['id', ...names], ['id']), { maxLength: 20_000 });
    expect(markdown.length).toBeLessThanOrEqual(20_000);
    expect(markdown).toContain('3000 breaking changes');
    expect(markdown).toMatch(/\d+ more/);
  });
});

describe('sarif', () => {
  it('reports incompatible changes with rule, fingerprint and location', () => {
    const report = compare(['id', 'name'], ['id', 'extra']);
    const sarif = JSON.parse(
      renderSarif(report, { locate: () => ({ uri: 'api.yaml', line: 7, column: 3 }) }),
    );
    const [run] = sarif.runs;
    expect(run.results).toHaveLength(1);
    expect(run.results[0]).toMatchObject({
      ruleId: 'response-required-field-removed',
      level: 'error',
      partialFingerprints: { 'apicompare/v1': report.changes[0]!.id },
      locations: [{ physicalLocation: { artifactLocation: { uri: 'api.yaml' }, region: { startLine: 7 } } }],
    });
    expect(run.tool.driver.rules.map((r: { id: string }) => r.id)).toEqual([
      'response-required-field-removed',
    ]);
  });

  it('marks accepted changes as suppressed', () => {
    const report = compare(
      ['id', 'name'],
      ['id'],
      {},
      { ignore: [{ match: { path: 'name' }, reason: 'agreed' }] },
    );
    const [result] = JSON.parse(renderSarif(report)).runs[0].results;
    expect(result.suppressions).toEqual([{ kind: 'external', justification: 'agreed' }]);
  });
});

describe('junit', () => {
  it('counts breaking changes and exceeded thresholds as failures', () => {
    const xml = renderJUnit(compare(['id', 'name'], ['id']));
    expect(xml).toContain('tests="2" failures="2"');
  });

  it('escapes markup and drops characters that XML forbids', () => {
    const xml = renderJUnit(compare(['id', HOSTILE], ['id']));
    expect(xml).not.toContain('<script>');
    expect(xml).not.toContain('\u001b');
  });
});

describe('workspaces', () => {
  const broken = compare(['id', 'name'], ['id']);
  const report = combineReports([
    { name: 'catalog', status: 'compared', report: broken },
    { name: 'web', status: 'new', message: 'No baseline yet.', dependsOn: [{ service: 'catalog' }] },
    { name: 'mail', status: 'failed', message: 'File not found.', dependsOn: [{ service: 'web' }] },
  ]);

  it('does not claim that nothing changed when nothing was compared', () => {
    const headline = (...services: Parameters<typeof combineReports>[0]) =>
      renderReport(combineReports(services), 'markdown').split('\n')[0];
    const same = compare(['id'], ['id']);
    expect(headline({ name: 'a', status: 'new' })).toBe(
      '## ✅ API compatibility: Nothing to compare with yet',
    );
    expect(headline({ name: 'a', status: 'new' }, { name: 'b', status: 'compared', report: same })).toBe(
      '## ✅ API compatibility: No changes',
    );
    expect(headline({ name: 'a', status: 'failed' }, { name: 'b', status: 'compared', report: same })).toBe(
      '## ❌ API compatibility: 1 service could not be compared',
    );
    const ignore = [{ match: { rule: '*' }, reason: 'Agreed.' }];
    const accepted = compare(['id', 'name'], ['id'], {}, { ignore });
    expect(headline({ name: 'a', status: 'compared', report: accepted })).toBe(
      '## ✅ API compatibility: Only accepted changes',
    );
  });

  it('names consumers that are affected directly and indirectly', () => {
    expect(report.downstream).toEqual([
      {
        provider: 'catalog',
        consumer: 'web',
        changes: [broken.changes[0]!.id],
        worst: 'breaking',
        indirect: ['mail'],
      },
    ]);
  });

  it.each(['text', 'html', 'markdown', 'sarif', 'junit', 'json'] as const)('renders as %s', (format) => {
    const output = renderReport(report, format);
    expect(output).toContain('catalog');
    if (format !== 'sarif') expect(output).toContain('File not found.');
  });

  it('narrows the impact to the operations a consumer uses', () => {
    const impact = (operations: string[]) =>
      combineReports([
        { name: 'catalog', status: 'compared', report: broken },
        { name: 'web', status: 'new', dependsOn: [{ service: 'catalog', operations }] },
      ]).downstream;
    expect(impact(['GET /other'])).toEqual([]);
    expect(impact(['GET /items/*'])).toHaveLength(1);
  });
});
