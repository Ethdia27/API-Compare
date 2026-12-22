import { compareDocuments, SpecParseError, type SpecSource } from '@apicompare/core';
import { protobufAdapter } from '@apicompare/protobuf';
import { defaultRules, wirePolicy } from '@apicompare/rules';
import { describe, expect, it } from 'vitest';

const files =
  (map: Record<string, string>) =>
  async (uri: string): Promise<SpecSource> => {
    if (!Object.hasOwn(map, uri)) throw new Error('not found');
    return { uri, content: map[uri]! };
  };
const parse = (content: string, imports: Record<string, string> = {}) =>
  protobufAdapter.parse({ content, uri: 'proto/acme/v1/users.proto' }, { loadExternal: files(imports) });

const proto = (body: string) => `syntax = "proto3";\npackage acme.v1;\n${body}`;
const service = 'service Users { rpc Get (Id) returns (User); }\nmessage Id { string id = 1; }\n';

async function diff(before: string, after: string, policy = {}) {
  return compareDocuments(await parse(proto(before)), await parse(proto(after)), {
    rules: defaultRules,
    ...policy,
  });
}
const rules = async (before: string, after: string) =>
  (await diff(service + before, service + after)).changes.map((c) => c.ruleId).sort();

describe('protobuf adapter', () => {
  it('reads services, messages, maps, oneofs, options and nested types', async () => {
    const document = await parse(
      proto(`
        import "google/protobuf/timestamp.proto";
        // Manages users.
        service Users {
          rpc Watch (stream Filter) returns (stream User) { option deprecated = true; option (google.api.http) = { get: "/v1/users" }; }
        }
        message Filter { reserved 4, 10 to 12; reserved "old"; optional string q = 1; }
        message User {
          string id = 1;
          repeated string tags = 2 [deprecated = true];
          map<string, Role> roles = 3;
          oneof contact { string email = 4; string phone = 5; }
          google.protobuf.Timestamp created = 6;
          enum Role { UNKNOWN = 0; ADMIN = 1; }
        }`),
    );
    expect(document.diagnostics).toEqual([]);
    expect(document.info).toEqual({ title: 'acme.v1', version: 'v1' });
    const [operation] = document.operations;
    expect(operation).toMatchObject({ id: 'acme.v1.Users/Watch', kind: 'rpc', deprecated: true });
    expect(operation!.attributes).toEqual([
      { name: 'client streaming', value: true },
      { name: 'server streaming', value: true },
      { name: 'HTTP mapping', value: { get: '/v1/users' } },
    ]);
    const types = new Map(document.types.map((t) => [t.name, t.type]));
    expect([...types.keys()].sort()).toEqual([
      'acme.v1.Filter',
      'acme.v1.User',
      'acme.v1.User.Role',
      'google.protobuf.Timestamp',
    ]);
    expect(types.get('acme.v1.Filter')).toMatchObject({
      reserved: {
        names: ['old'],
        ranges: [
          [4, 4],
          [10, 12],
        ],
      },
    });
    expect(types.get('acme.v1.User')).toMatchObject({
      properties: [
        { name: 'id', tag: 1, type: { encoding: 'string' } },
        { name: 'tags', deprecated: true, type: { kind: 'array' } },
        { name: 'roles', type: { kind: 'object', additional: { kind: 'ref', name: 'acme.v1.User.Role' } } },
        { name: 'email', group: 'contact' },
        { name: 'phone', group: 'contact' },
        { name: 'created', type: { kind: 'ref', name: 'google.protobuf.Timestamp' } },
      ],
    });
  });

  it('resolves imports against the ancestors of the entry file', async () => {
    const document = await parse(
      proto('import "acme/common/money.proto"; message Order { acme.common.Money total = 1; }'),
      {
        'proto/acme/common/money.proto':
          'syntax = "proto3"; package acme.common; message Money { int64 cents = 1; }',
      },
    );
    expect(document.diagnostics).toEqual([]);
    expect(document.types.map((t) => [t.name, t.exposed])).toEqual([
      ['acme.v1.Order', ['input', 'output']],
      ['acme.common.Money', undefined],
    ]);
  });

  it('keeps going when an import is missing, and says so', async () => {
    const document = await parse(proto('import "gone.proto"; message A { Gone x = 1; string y = 2; }'));
    expect(document.diagnostics.map((d) => d.code)).toEqual(['import-not-found']);
  });

  it('reads proto2 and editions', async () => {
    const legacy = await parse(
      'syntax = "proto2"; message A { required string x = 1; optional int32 n = 2 [default = 7]; }',
    );
    expect(legacy.types[0]!.type).toMatchObject({
      properties: [
        { name: 'x', required: true },
        { name: 'n', required: false, type: { default: 7 } },
      ],
    });
    const edition = await parse('edition = "2023"; message A { string x = 1; }');
    expect(edition.formatVersion).toBe('2023');
  });

  it.each(['message A { string x = ; }', 'garbage', 'syntax = "proto3"; message A {'])(
    'rejects %s',
    async (content) => {
      await expect(parse(content)).rejects.toThrow(SpecParseError);
    },
  );
});

describe('protobuf compatibility', () => {
  it.each<[string, string, string, string[]]>([
    [
      'field added',
      'message User { string a = 1; }',
      'message User { string a = 1; string b = 2; }',
      ['response-field-added'],
    ],
    [
      'field removed',
      'message User { string a = 1; string b = 2; }',
      'message User { string a = 1; }',
      ['protobuf-field-removed'],
    ],
    [
      'field removed and reserved',
      'message User { string a = 1; string b = 2; }',
      'message User { reserved 2; string a = 1; }',
      ['protobuf-reserved-field-removed'],
    ],
    [
      'field renamed',
      'message User { string a = 1; }',
      'message User { string z = 1; }',
      ['protobuf-field-renamed'],
    ],
    [
      'field renumbered',
      'message User { string a = 1; }',
      'message User { string a = 2; }',
      ['protobuf-field-renumbered'],
    ],
    [
      'reserved number reused',
      'message User { reserved 2; string a = 1; }',
      'message User { string a = 1; string b = 2; }',
      ['protobuf-reserved-field-reused'],
    ],
    [
      'compatible wire type',
      'message User { int32 a = 1; }',
      'message User { int64 a = 1; }',
      ['protobuf-wire-compatible-type-change'],
    ],
    [
      'incompatible wire type',
      'message User { int32 a = 1; }',
      'message User { string a = 1; }',
      ['protobuf-wire-incompatible'],
    ],
    [
      'zigzag is not varint',
      'message User { int32 a = 1; }',
      'message User { sint32 a = 1; }',
      ['protobuf-wire-incompatible'],
    ],
    [
      'moved into oneof',
      'message User { string a = 1; }',
      'message User { oneof o { string a = 1; } }',
      ['protobuf-oneof-changed'],
    ],
    [
      'became repeated',
      'message User { string a = 1; }',
      'message User { repeated string a = 1; }',
      ['type-incompatible'],
    ],
    [
      'enum value renumbered',
      'message User { E e = 1; } enum E { A = 0; B = 1; }',
      'message User { E e = 1; } enum E { A = 0; B = 2; }',
      ['enum-value-renumbered'],
    ],
    [
      'enum value renamed',
      'message User { E e = 1; } enum E { A = 0; B = 1; }',
      'message User { E e = 1; } enum E { A = 0; C = 1; }',
      ['enum-value-renamed'],
    ],
    [
      'enum value removed',
      'message User { E e = 1; } enum E { A = 0; B = 1; }',
      'message User { E e = 1; } enum E { A = 0; }',
      ['protobuf-enum-value-removed'],
    ],
    [
      'alias removed',
      'message User { E e = 1; } enum E { option allow_alias = true; A = 0; B = 0; }',
      'message User { E e = 1; } enum E { A = 0; }',
      ['protobuf-enum-value-removed'],
    ],
  ])('%s', async (_name, before, after, expected) => {
    expect(await rules(before, after)).toEqual(expected);
  });

  it('treats a change of streaming mode as breaking', async () => {
    const rpc = (output: string) => `service S { rpc A (M) returns (${output}); } message M {}`;
    expect((await diff(rpc('M'), rpc('stream M'))).changes).toMatchObject([
      { ruleId: 'grpc-streaming-changed', before: false, after: true },
    ]);
  });

  it('recognises a package bump as renamed operations', async () => {
    const v1 = proto(`${service}message User { string a = 1; }`);
    const report = compareDocuments(await parse(v1), await parse(v1.replaceAll('acme.v1', 'acme.v2')), {
      rules: defaultRules,
    });
    expect(report.changes.map((c) => c.ruleId)).toEqual([
      'endpoint-renamed',
      'protobuf-type-renamed',
      'protobuf-type-renamed',
      'api-version-changed',
    ]);
  });

  it('ignores names under the wire policy', async () => {
    const report = await diff('message User { string a = 1; }', 'message User { string z = 1; }', {
      policy: wirePolicy,
    });
    expect(report.summary.compatibility).toMatchObject({ breaking: 0, risky: 0 });
  });
});
