import { asyncApiAdapter } from '@apicompare/asyncapi';
import { compareDocuments, SpecParseError } from '@apicompare/core';
import { defaultRules } from '@apicompare/rules';
import { describe, expect, it } from 'vitest';

const parse = (content: string) => asyncApiAdapter.parse({ content }, {});

const v2 = (properties: string, { direction = 'subscribe', required = '[id]' } = {}) => `
asyncapi: 2.6.0
info: { title: Events, version: 1.0.0 }
servers:
  production: { url: 'broker.test:9092', protocol: kafka, security: [{ sasl: [] }] }
channels:
  user/{userId}/signedup:
    parameters: { userId: { schema: { type: string } } }
    ${direction}:
      operationId: userSignedUp
      message:
        name: UserSignedUp
        payload: { type: object, required: ${required}, properties: { ${properties} } }
components: { securitySchemes: { sasl: { type: scramSha256 } } }
`;

const v3 = (properties: string) => `
asyncapi: 3.0.0
info: { title: Events, version: 1.0.0 }
servers:
  production: { host: 'broker.test:9092', protocol: kafka, security: [{ $ref: '#/components/securitySchemes/sasl' }] }
channels:
  signups:
    address: user/{userId}/signedup
    parameters: { userId: {} }
    messages:
      UserSignedUp: { payload: { type: object, required: [id], properties: { ${properties} } } }
operations:
  userSignedUp: { action: send, channel: { $ref: '#/channels/signups' } }
components: { securitySchemes: { sasl: { type: scramSha256 } } }
`;

async function diff(before: string, after: string) {
  const report = compareDocuments(await parse(before), await parse(after), { rules: defaultRules });
  return report.changes.map((c) => [c.ruleId, c.path]);
}

describe('asyncapi adapter', () => {
  it('reads channels from the point of view of the application', async () => {
    const document = await parse(v2('id: { type: string }'));
    expect(document.diagnostics).toEqual([]);
    expect(document.servers).toMatchObject([{ url: 'kafka://broker.test:9092' }]);
    expect(document.operations).toMatchObject([
      {
        id: 'send user/{}/signedup',
        kind: 'send',
        operationId: 'userSignedUp',
        security: [[{ scheme: 'sasl', scopes: [] }]],
        parameters: [{ name: 'userId', in: 'path' }],
        responses: [{ status: 'message' }],
      },
    ]);
  });

  it('considers a migration from version 2 to version 3 a non-event', async () => {
    expect(await diff(v2('id: { type: string }'), v3('id: { type: string }'))).toEqual([]);
  });

  it('judges the same edit by who receives the message', async () => {
    const [before, after] = ['id: { type: string }', 'id: { type: string }, plan: { type: string }'];
    const required = '[id, plan]';
    expect(await diff(v2(before), v2(after, { required }))).toEqual([
      ['response-field-added', 'send user/{userId}/signedup › message › payload.plan'],
    ]);
    expect(
      await diff(v2(before, { direction: 'publish' }), v2(after, { direction: 'publish', required })),
    ).toEqual([['request-required-field-added', 'receive user/{userId}/signedup › request › payload.plan']]);
  });

  it('matches alternatives of a channel by message name', async () => {
    const channel = (messages: string) => `
asyncapi: 2.6.0
info: { title: E, version: '1' }
channels: { a: { subscribe: { message: { oneOf: [${messages}] } } } }
components:
  messages:
    Created: { payload: { type: object, properties: { id: { type: string } } } }
    Deleted: { payload: { type: object, properties: { id: { type: string } } } }
`;
    const ref = (name: string) => `{ $ref: '#/components/messages/${name}' }`;
    expect(
      await diff(
        channel(`${ref('Created')}, ${ref('Deleted')}`),
        channel(`${ref('Deleted')}, ${ref('Created')}`),
      ),
    ).toEqual([]);
  });

  it('applies traits, and lets the message override them', async () => {
    const document = await parse(`
asyncapi: 2.6.0
info: { title: E, version: '1' }
channels:
  a:
    publish:
      message:
        contentType: application/xml
        traits: [{ contentType: text/plain, headers: { type: object, required: [trace], properties: { trace: { type: string } } } }]
        payload: { type: string }
`);
    expect(document.operations[0]!.request!.content[0]).toMatchObject({
      mediaType: 'application/xml',
      type: { properties: [{ name: 'payload' }, { name: 'headers', required: true }] },
    });
  });

  it('models request and reply', async () => {
    const document = await parse(`
asyncapi: 3.0.0
info: { title: E, version: '1' }
channels:
  ping: { address: ping, messages: { Ping: { payload: { type: string } } } }
  pong: { address: pong, messages: { Pong: { payload: { type: integer } } } }
operations:
  ping: { action: receive, channel: { $ref: '#/channels/ping' }, reply: { channel: { $ref: '#/channels/pong' } } }
`);
    expect(document.operations).toMatchObject([{ id: 'receive ping', responses: [{ status: 'reply' }] }]);
  });

  it('does not pretend to understand Avro, but notices when it changes', async () => {
    const avro = (type: string) => `
asyncapi: 2.6.0
info: { title: E, version: '1' }
channels: { a: { subscribe: { message: { schemaFormat: application/vnd.apache.avro;version=1.9.0, payload: { type: ${type} } } } } }`;
    expect(await diff(avro('int'), avro('long'))).toEqual([
      ['unsupported-constraint-changed', 'send a › message › payload'],
    ]);
  });

  it.each(['asyncapi: 1.2.0', 'asyncapi: 2.6.0\n  bad: [', '[]'])('rejects %s', async (content) => {
    await expect(parse(content)).rejects.toThrow(SpecParseError);
  });
});
