/** Limits are several times what a current laptop needs, so that they catch changes in complexity, not slow machines. */
import { type ComparisonReport, compareSpecs } from '@apicompare/sdk';
import { expect, it } from 'vitest';

type Json = Record<string, unknown>;

async function timed(old: Json, next: Json): Promise<{ report: ComparisonReport; ms: number }> {
  const [a, b] = [old, next].map((spec) => ({ uri: 'openapi.json', content: JSON.stringify(spec) }));
  const started = performance.now();
  const report = await compareSpecs(a!, b!);
  const ms = performance.now() - started;
  console.log(
    `${Math.round(a!.content.length / 1024)} KB, ${report.changes.length} changes: ${Math.round(ms)} ms`,
  );
  return { report, ms };
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: unknown) => ({ content: { 'application/json': { schema } } });
const document = (paths: Json, schemas: Json): Json => ({
  openapi: '3.1.0',
  info: { title: 'Large', version: '1.0.0' },
  paths,
  components: { schemas },
});

/** Resources with CRUD operations, each using a few of many shared types. */
function realistic(resources: number, edit = false): Json {
  const paths: Json = {};
  const schemas: Json = { Problem: { type: 'object', properties: { code: { type: 'string' } } } };
  for (let i = 0; i < resources; i++) {
    const name = `Resource${i}`;
    schemas[name] = {
      type: 'object',
      required: ['id', ...(edit && i % 10 === 0 ? ['status'] : [])],
      properties: {
        id: { type: 'string', format: 'uuid' },
        status: { type: 'string', enum: ['a', 'b', ...(edit && i % 7 === 0 ? ['c'] : [])] },
        parent: ref(`Resource${Math.floor(i / 2)}`),
        next: ref(`Resource${(i + 1) % resources}`),
        ...Object.fromEntries(
          Array.from({ length: 12 }, (_, f) => [`field${f}`, { type: 'string', maxLength: 100 + f }]),
        ),
        ...(edit && i % 5 === 0 ? {} : { legacy: { type: 'integer' } }),
      },
    };
    const id = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };
    const failure = { description: '', ...json(ref('Problem')) };
    const success = { description: '', ...json(ref(name)) };
    paths[`/resources-${i}`] = {
      get: {
        responses: { 200: { description: '', ...json({ type: 'array', items: ref(name) }) }, 400: failure },
      },
      post: { requestBody: json(ref(name)), responses: { 201: success, 400: failure } },
    };
    if (!(edit && i % 20 === 0)) {
      paths[`/resources-${i}/{id}`] = {
        get: { parameters: [id], responses: { 200: success, 404: failure } },
        put: { parameters: [id], requestBody: json(ref(name)), responses: { 200: success, 404: failure } },
        delete: { parameters: [id], responses: { 204: { description: '' }, 404: failure } },
      };
    }
  }
  return document(paths, schemas);
}

it('compares 2500 operations and 500 connected types in seconds', async () => {
  const { report, ms } = await timed(realistic(500), realistic(500, true));
  expect(report.old.operations).toBe(2500);
  expect(report.changes.length).toBeGreaterThan(200);
  expect(ms).toBeLessThan(15_000);
});

it('grows with the size of the specification, not with its square', async () => {
  const small = await timed(realistic(150), realistic(150, true));
  const large = await timed(realistic(600), realistic(600, true));
  // Four times the size. Every operation reaches up to every type here, so the usages alone grow quadratically.
  expect(large.ms / small.ms).toBeLessThan(30);
});

it('handles a dense network of recursive types', async () => {
  const network = (type: string): Json =>
    document(
      {
        '/x': {
          post: { requestBody: json(ref('T0')), responses: { 200: { description: '', ...json(ref('T0')) } } },
        },
      },
      Object.fromEntries(
        Array.from({ length: 200 }, (_, i) => [
          `T${i}`,
          {
            type: 'object',
            properties: Object.fromEntries([
              ['value', { type }],
              ...Array.from({ length: 40 }, (_, f) => [`f${f}`, ref(`T${(i * 7 + f * 13) % 200}`)]),
            ]),
          },
        ]),
      ),
    );
  const { report, ms } = await timed(network('string'), network('integer'));
  expect(report.changes).toHaveLength(200);
  expect(ms).toBeLessThan(10_000);
});

it('follows long chains of references without exhausting the stack', async () => {
  const chain = (leaf: string): Json =>
    document(
      { '/x': { get: { responses: { 200: { description: '', ...json(ref('T0')) } } } } },
      Object.fromEntries(
        Array.from({ length: 5000 }, (_, i) => [
          `T${i}`,
          i === 4999 ? { type: leaf } : { type: 'object', properties: { next: ref(`T${i + 1}`) } },
        ]),
      ),
    );
  const { report, ms } = await timed(chain('string'), chain('integer'));
  expect(report.changes.map((c) => c.affectedOperations.length)).toEqual([1]);
  expect(ms).toBeLessThan(5_000);
});

it('handles deeply nested schemas', async () => {
  const nested = (leaf: string): Json => {
    let schema: Json = { type: leaf };
    for (let i = 0; i < 80; i++) schema = { type: 'object', properties: { child: schema } };
    return document({}, { Deep: schema });
  };
  const { report, ms } = await timed(nested('string'), nested('integer'));
  expect(report.changes).toHaveLength(1);
  expect(ms).toBeLessThan(5_000);
});

it('matches thousands of renamed operations and values', async () => {
  const wide = (prefix: string): Json =>
    document(
      Object.fromEntries(
        Array.from({ length: 1500 }, (_, i) => [
          `/${prefix}/group-${i % 40}/item-${i}`,
          {
            get: {
              responses: {
                200: {
                  description: '',
                  ...json({ type: 'object', properties: { [`p${i}`]: { type: 'string' } } }),
                },
              },
            },
          },
        ]),
      ),
      { Codes: { type: 'string', enum: Array.from({ length: 5000 }, (_, i) => `${prefix}-${i}`) } },
    );
  const { ms } = await timed(wide('v1'), wide('v2'));
  expect(ms).toBeLessThan(15_000);
});
