import { type ApiDocument, compareDocuments, SpecParseError, type SpecSource } from '@apicompare/core';
import { openApiAdapter } from '@apicompare/openapi';
import { defaultRules } from '@apicompare/rules';
import { describe, expect, it } from 'vitest';

type Files = Record<string, string>;
const loader =
  (files: Files) =>
  async (uri: string): Promise<SpecSource> => {
    if (!Object.hasOwn(files, uri)) throw new Error(`${uri} does not exist`);
    return { uri, content: files[uri]! };
  };
const parse = (content: string | object, files: Files = {}): Promise<ApiDocument> =>
  openApiAdapter.parse(
    { uri: 'api/openapi.yaml', content: typeof content === 'string' ? content : JSON.stringify(content) },
    { loadExternal: loader(files) },
  );

async function diff(before: string | object, after: string | object, files?: [Files, Files]) {
  const report = compareDocuments(await parse(before, files?.[0]), await parse(after, files?.[1]), {
    rules: defaultRules,
  });
  return report.changes.map((c) => [c.ruleId, c.path]);
}

const doc = (body: string) => `openapi: 3.1.0\ninfo: { title: T, version: 1.0.0 }\n${body}`;
const response = (schema: string) =>
  doc(
    `paths: { /a: { get: { responses: { '200': { description: ok, content: { application/json: { schema: ${schema} } } } } } } }`,
  );

const SWAGGER = `
swagger: '2.0'
info: { title: Shop, version: 1.0.0 }
host: shop.test
basePath: /v1
schemes: [https]
consumes: [application/json]
produces: [application/json]
securityDefinitions:
  key: { type: apiKey, in: header, name: X-Key }
  basic: { type: basic }
  oauth: { type: oauth2, flow: accessCode, authorizationUrl: 'https://a.test', tokenUrl: 'https://t.test', scopes: { read: r } }
security: [{ key: [] }]
paths:
  /pets:
    get:
      operationId: listPets
      parameters:
        - { name: tags, in: query, type: array, items: { type: string }, collectionFormat: multi }
        - { name: ids, in: query, type: array, items: { type: integer }, collectionFormat: csv }
        - { name: limit, in: query, type: integer, maximum: 100, exclusiveMaximum: true, default: 20 }
      responses:
        200:
          description: ok
          headers: { X-Total: { type: integer } }
          schema: { type: array, items: { $ref: '#/definitions/Pet' } }
        default: { description: error, schema: { $ref: '#/definitions/Error' } }
    post:
      security: [{ oauth: [read] }]
      parameters: [{ name: pet, in: body, required: true, schema: { $ref: '#/definitions/Pet' } }]
      responses: { 201: { description: created } }
  /upload:
    post:
      consumes: [multipart/form-data]
      parameters: [{ name: note, in: formData, type: string, required: true }]
      responses: { 204: { description: done } }
definitions:
  Error: { type: object, properties: { message: { type: string } } }
  Pet:
    type: object
    required: [id]
    properties: { id: { type: integer, format: int64, readOnly: true }, name: { type: string, x-nullable: true } }
`;

const openApi3 = (version: '3.0.3' | '3.1.0') => `
openapi: ${version}
info: { title: Shop, version: 1.0.0 }
servers: [{ url: 'https://shop.test/v1/' }]
security: [{ key: [] }]
paths:
  /pets:
    get:
      operationId: listPets
      parameters:
        - { name: tags, in: query, schema: { type: array, items: { type: string } } }
        - { name: ids, in: query, explode: false, schema: { type: array, items: { type: integer } } }
        - { name: limit, in: query, schema: { type: integer, ${version === '3.0.3' ? 'maximum: 100, exclusiveMaximum: true' : 'exclusiveMaximum: 100'}, default: 20 } }
      responses:
        '200':
          description: ok
          headers: { X-Total: { schema: { type: integer } } }
          content: { application/json: { schema: { type: array, items: { $ref: '#/components/schemas/Pet' } } } }
        default: { $ref: '#/components/responses/Error' }
    post:
      security: [{ oauth: [read] }]
      requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/Pet' } } } }
      responses: { '201': { description: created } }
  /upload:
    post:
      requestBody:
        required: true
        content: { multipart/form-data: { schema: { type: object, required: [note], properties: { note: { type: string } } } } }
      responses: { '204': { description: done } }
components:
  responses:
    Error: { description: error, content: { application/json: { schema: { $ref: '#/components/schemas/Error' } } } }
  securitySchemes:
    key: { type: apiKey, in: header, name: X-Key }
    basic: { type: http, scheme: Basic }
    oauth: { type: oauth2, flows: { authorizationCode: { authorizationUrl: 'https://a.test', tokenUrl: 'https://t.test', scopes: { read: r } } } }
  schemas:
    Error: { type: object, properties: { message: { type: string } } }
    Pet:
      type: object
      required: [id]
      properties:
        id: { type: integer, format: int64, readOnly: true }
        name: { type: ${version === '3.0.3' ? 'string, nullable: true' : '[string, "null"]'} }
`;

describe('versions of the specification', () => {
  it('reads Swagger 2.0, OpenAPI 3.0 and OpenAPI 3.1 into the same model', async () => {
    for (const content of [SWAGGER, openApi3('3.0.3'), openApi3('3.1.0')]) {
      expect((await parse(content)).diagnostics).toEqual([]);
    }
    expect(await diff(SWAGGER, openApi3('3.0.3'))).toEqual([]);
    expect(await diff(openApi3('3.0.3'), openApi3('3.1.0'))).toEqual([]);
    expect(await diff(openApi3('3.1.0'), SWAGGER)).toEqual([]);
  });

  it.each([
    ['openapi: 4.0.0', 'not supported'],
    ['swagger: "1.2"', 'not supported'],
    ['info: {}', 'neither'],
    ['[]', 'must be an object'],
    ['', 'is empty'],
    ['openapi: 3.0.0\npaths: [unclosed', 'not valid YAML'],
    ['{"openapi": "3.0.0", }}', 'not valid YAML'],
  ])('rejects %j', async (content, message) => {
    await expect(parse(content)).rejects.toThrow(SpecParseError);
    await expect(parse(content)).rejects.toThrow(message);
  });
});

describe('references', () => {
  const split = (user: string): [string, Files] => [
    doc(`paths: { /users: { $ref: './paths/users.yaml#/collection' } }`),
    {
      'api/paths/users.yaml': `collection: { get: { responses: { '200': { description: ok, content: { application/json: { schema: { $ref: '../schemas/User.yaml' } } } } } } }`,
      'api/schemas/User.yaml': user,
    },
  ];

  it('follows references across files and names the shared schema after its file', async () => {
    const [entry, before] = split('{ type: object, required: [id], properties: { id: { type: string } } }');
    const [, after] = split('{ type: object, properties: { id: { type: string } } }');
    expect(await diff(entry, entry, [before, after])).toEqual([
      ['response-field-became-optional', 'User › id'],
    ]);
    const document = await parse(entry, before);
    expect(document.diagnostics).toEqual([]);
    expect(document.types).toMatchObject([{ name: 'User', source: 'api/schemas/User.yaml#' }]);
  });

  it('reports what cannot be resolved, with its position, and carries on', async () => {
    const document = await parse(
      doc(
        `paths: { /a: { get: { responses: { '200': { $ref: '#/components/responses/Gone' }, '404': { $ref: './gone.yaml' } } } } }`,
      ),
    );
    expect(document.diagnostics).toMatchObject([
      { code: 'external-reference', pointer: '#/paths/~1a/get/responses/404' },
      { code: 'unresolved-reference', pointer: '#/paths/~1a/get/responses/200' },
    ]);
  });

  it('survives circular references of every kind', async () => {
    const circular = doc(`
paths:
  /a: { $ref: '#/paths/~1b' }
  /b: { $ref: '#/paths/~1a' }
  /c: { get: { responses: { '200': { description: ok, content: { application/json: { schema: { $ref: '#/components/schemas/Alias' } } } } } } }
components:
  schemas:
    Alias: { $ref: '#/components/schemas/Alias' }
    Self: { allOf: [{ $ref: '#/components/schemas/Self' }, { type: object }] }
    Tree: { type: object, properties: { children: { type: array, items: { $ref: '#/components/schemas/Tree' } } } }`);
    const document = await parse(circular);
    expect(document.operations.map((o) => o.label)).toEqual(['GET /c']);
    expect(await diff(circular, circular)).toEqual([]);
  });
});

describe('schema composition', () => {
  const animals = (base: string, dog = '') =>
    doc(`
paths:
  /dog: { get: { responses: { '200': { description: ok, content: { application/json: { schema: { $ref: '#/components/schemas/Dog' } } } } } } }
  /cat: { get: { responses: { '200': { description: ok, content: { application/json: { schema: { $ref: '#/components/schemas/Cat' } } } } } } }
components:
  schemas:
    Animal: { type: object, required: [name], properties: { name: { type: string } ${base} } }
    Dog: { allOf: [{ $ref: '#/components/schemas/Animal' }, { type: object, properties: { breed: { type: string } ${dog} } }] }
    Cat: { allOf: [{ $ref: '#/components/schemas/Animal' }, { type: object, properties: { indoor: { type: boolean } } }] }`);

  it('reports a change in a shared base once, for all derived schemas', async () => {
    const report = compareDocuments(
      await parse(animals(', age: { type: integer }')),
      await parse(animals('')),
      { rules: defaultRules },
    );
    expect(report.changes).toMatchObject([
      { path: 'Animal › age', affectedOperations: [{ label: 'GET /cat' }, { label: 'GET /dog' }] },
    ]);
  });

  it('does not mind a field moving from the derived schema to the base', async () => {
    const [before, after] = [animals('', ', age: { type: integer }'), animals(', age: { type: integer }')];
    const report = compareDocuments(await parse(before), await parse(after), { rules: defaultRules });
    // Dogs always had an age. Only cats gained one.
    expect(report.changes).toMatchObject([
      { ruleId: 'response-field-added', path: 'Animal › age', affectedOperations: [{ label: 'GET /cat' }] },
    ]);
  });

  it('honours nullable next to a reference inside allOf', async () => {
    const pet = (nullable: string) =>
      response(
        `{ type: object, properties: { a: { allOf: [{ $ref: '#/components/schemas/P'${nullable} }, { type: object, nullable: true }] } } }`,
      )
        .replace('3.1.0', '3.0.3')
        .concat('\ncomponents: { schemas: { P: { type: object, properties: { b: { type: string } } } } }');
    expect((await diff(pet(''), pet(', nullable: true'))).map(([rule]) => rule)).toEqual([
      'response-became-nullable',
    ]);
  });

  it('treats an equivalent spelling as equal', async () => {
    const pairs = [
      ['{ type: string, nullable: true }', '{ type: [string, "null"] }'],
      ['{ anyOf: [{ type: string }, { type: "null" }] }', '{ type: [string, "null"] }'],
      ['{ oneOf: [{ const: a }, { const: b }] }', '{ type: string, enum: [b, a] }'],
      [
        '{ allOf: [{ type: object, properties: { a: { type: string } } }, { required: [a] }] }',
        '{ type: object, required: [a], properties: { a: { type: string } } }',
      ],
      ['{ type: integer, exclusiveMinimum: 0 }', '{ type: integer, minimum: 1 }'],
      ['{ type: [integer, number] }', '{ type: number }'],
      ['{ type: object, unevaluatedProperties: false }', '{ type: object, additionalProperties: false }'],
    ];
    for (const [a, b] of pairs) expect(await diff(response(a!), response(b!)), `${a} vs ${b}`).toEqual([]);
  });

  it('notices that renaming a schema changes an implicit discriminator value', async () => {
    const pets = (name: string) =>
      doc(`
paths: { /a: { get: { responses: { '200': { description: ok, content: { application/json: { schema: { oneOf: [{ $ref: '#/components/schemas/${name}' }, { $ref: '#/components/schemas/Dog' }], discriminator: { propertyName: kind } } } } } } } } }
components: { schemas: { ${name}: { type: object, properties: { kind: { type: string }, meow: { type: boolean } } }, Dog: { type: object, properties: { kind: { type: string }, bark: { type: boolean } } } } }`);
    expect(await diff(pets('Cat'), pets('Kitty'))).toEqual([
      ['discriminator-changed', 'GET /a › response 200'],
      ['schema-renamed', 'Cat'],
    ]);
  });

  it('flags keywords it cannot interpret, even behind a reference', async () => {
    const conditional = (then: string) =>
      doc(`paths: { /a: { get: { responses: { '200': { description: ok, content: { application/json: { schema: { type: object, if: { properties: { a: { const: 1 } } }, then: { $ref: '#/components/schemas/Then' } } } } } } } } }
components: { schemas: { Then: { required: [${then}] } } }`);
    expect((await diff(conditional('b'), conditional('c'))).map(([rule]) => rule)).toContain(
      'unsupported-constraint-changed',
    );
  });
});

describe('operations', () => {
  it('understands webhooks and callbacks as outgoing messages', async () => {
    const event = (required: string) =>
      doc(`
webhooks: { orderPaid: { post: { requestBody: { content: { application/json: { schema: { $ref: '#/components/schemas/Order' } } } }, responses: { '200': { description: ok } } } } }
paths:
  /subscriptions:
    post:
      callbacks: { changed: { '{$request.body#/url}': { post: { requestBody: { content: { application/json: { schema: { $ref: '#/components/schemas/Order' } } } }, responses: { '200': { description: ok } } } } } }
      responses: { '204': { description: ok } }
components: { schemas: { Order: { type: object, required: ${required}, properties: { id: { type: string } } } } }`);
    const report = compareDocuments(await parse(event('[id]')), await parse(event('[]')), {
      rules: defaultRules,
    });
    expect(report.changes).toMatchObject([
      {
        ruleId: 'response-field-became-optional',
        affectedOperations: [
          { label: 'callback changed of POST /subscriptions', usages: ['message'] },
          { label: 'webhook orderPaid', usages: ['message'] },
        ],
      },
    ]);
  });

  it('applies path-level parameters, overrides and reserved headers', async () => {
    const document = await parse(
      doc(`
paths:
  /a/{id}:
    parameters:
      - { name: id, in: path, required: true, schema: { type: string } }
      - { name: q, in: query, schema: { type: string } }
    get:
      parameters: [{ name: q, in: query, required: true, schema: { type: integer } }, { name: Authorization, in: header, schema: { type: string } }]
      responses: {}`),
    );
    expect(
      document.operations[0]!.parameters.map((p) => [
        p.name,
        p.required,
        p.type.kind === 'scalar' && p.type.scalar,
      ]),
    ).toEqual([
      ['id', true, 'string'],
      ['q', true, 'integer'],
    ]);
  });

  it('keeps ambiguous paths apart', async () => {
    const ambiguous = doc(
      'paths: { "/a/{x}": { get: { responses: {} } }, "/a/{y}": { get: { responses: {} } } }',
    );
    const document = await parse(ambiguous);
    expect(document.operations).toHaveLength(2);
    expect(document.diagnostics).toMatchObject([{ code: 'ambiguous-path', severity: 'warning' }]);
    expect(await diff(ambiguous, ambiguous)).toEqual([]);
  });

  it.each<[string, string, string, string[]]>([
    [
      'success status changed',
      `'200': { description: ok }`,
      `'201': { description: ok }`,
      ['success-status-changed'],
    ],
    [
      'error removed',
      `'200': { description: ok }, '404': { description: no }`,
      `'200': { description: ok }`,
      ['error-response-removed'],
    ],
    [
      'error covered by default',
      `'200': { description: ok }, '404': { description: no }, default: { description: e }`,
      `'200': { description: ok }, default: { description: e }`,
      ['response-generalised'],
    ],
    [
      'error added',
      `'200': { description: ok }`,
      `'200': { description: ok }, '429': { description: slow down }`,
      ['error-response-added'],
    ],
  ])('%s', async (_name, before, after, expected) => {
    const at = (responses: string) => doc(`paths: { /a: { get: { responses: { ${responses} } } } }`);
    expect((await diff(at(before), at(after))).map(([rule]) => rule)).toEqual(expected);
  });
});
