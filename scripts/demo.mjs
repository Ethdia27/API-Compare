// Starts a server with an in-memory database and example data: pnpm build && pnpm demo
import { readFile } from 'node:fs/promises';
import {
  connect,
  createApp,
  createInlineEvaluator,
  createTeam,
  createToken,
  readConfig,
} from '../packages/server/dist/index.js';

const port = Number(process.env.PORT ?? 3000);
const url = `http://localhost:${port}`;
const config = { ...readConfig({ DATABASE_URL: 'pglite:memory', PORT: String(port) }), logLevel: 'warn' };
const connection = await connect(config.databaseUrl);
await connection.migrate();
const team = await createTeam(connection.db, 'Example Shop');
const create = (name, role) => createToken(connection.db, { teamId: team.id, name, role });
const { token: admin } = await create('Robin (platform)', 'admin');
const { token: ci } = await create('CI', 'publisher');
const app = await createApp({ config, db: connection.db, evaluator: createInlineEvaluator() });
await app.listen({ host: '127.0.0.1', port });

const example = (file) => readFile(new URL(`../examples/${file}`, import.meta.url), 'utf8');

async function send(token, method, path, body) {
  const response = await fetch(`${url}/api/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const content = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${content.error.message}`);
  return content;
}

const project = (slug, name, description, more = {}) =>
  send(admin, 'POST', '/projects', { slug, name, description, ...more });
const upload = (slug, uri, content, more = {}) =>
  send(ci, 'POST', `/projects/${slug}/versions`, {
    spec: { uri, content, files: more.files ?? {} },
    ...more.body,
  });
const propose = (slug, uri, content, origin, files = {}) =>
  send(ci, 'POST', `/projects/${slug}/comparisons`, { spec: { uri, content, files }, origin });

await project('orders', 'Orders', 'Takes and tracks customer orders.');
let orders = await example('openapi/orders-v1.yaml');
await upload('orders', 'openapi.yaml', orders);
orders = await example('openapi/orders-v1.5-compatible.yaml');
await upload('orders', 'openapi.yaml', orders);
/** Each release edits the one before. */
for (const [version, ...edits] of [
  ['1.5.1', ['maxLength: 1000', 'maxLength: 2000']],
  [
    '1.6.0',
    ['maximum: 100, default: 20', 'maximum: 100, default: 25'],
    ['shipped, cancelled]', 'shipped, cancelled, returned]'],
  ],
  ['1.7.0', ['        giftMessage: { type: string }\n', ''], ['maxLength: 2000', 'maxLength: 800']],
  [
    '2.0.0',
    [
      '        trackingUrl: { type: string, format: uri }\n        estimatedDelivery',
      '        estimatedDelivery',
    ],
    ['name: { type: string }\n        address', 'fullName: { type: string }\n        address'],
    ['/orders/{orderId}/receipt', '/orders/{orderId}/invoice'],
  ],
  [
    '2.1.0',
    [
      'carrier: { type: string }',
      'carrier: { type: string }\n        dispatchedAt: { type: string, format: date-time }',
    ],
  ],
]) {
  for (const [from, to] of [[/version: [\d.]+/, `version: ${version}`], ...edits]) {
    if (typeof from === 'string' && !orders.includes(from))
      throw new Error(`Demo data is out of date: ${from}`);
    orders = orders.replace(from, to);
  }
  await upload('orders', 'openapi.yaml', orders);
}
await propose(
  'orders',
  'openapi.yaml',
  orders.replace('note: {', 'comment: {').replace('version: 2.1.0', 'version: 2.2.0'),
  {
    pullRequest: 418,
    branch: 'rename-order-note',
    commit: '3f2a91c07d',
  },
);
await propose(
  'orders',
  'openapi.yaml',
  (await example('openapi/orders-v2-breaking.yaml')).replace(/version: [\d.]+/, 'version: 3.0.0'),
  {
    pullRequest: 421,
    branch: 'checkout-rework',
    commit: 'b81d4e55aa',
  },
);

const proto = async (version, name) => example(`protobuf/${version}/payments/${name}.proto`);
await project('payments', 'Payments', 'Authorises and captures payments over gRPC.');
for (const version of ['v1', 'v2']) {
  await upload('payments', 'payments/payments.proto', await proto(version, 'payments'), {
    files: { 'payments/money.proto': await proto(version, 'money') },
    body: { label: version === 'v1' ? '2026.10' : '2026.11' },
  });
}

await project('catalog', 'Product catalogue', 'GraphQL API behind the shop and the apps.');
const catalog = await example('graphql/catalog-v1.graphql');
await upload('catalog', 'schema.graphql', catalog, { body: { label: '41' } });
await upload(
  'catalog',
  'schema.graphql',
  catalog.replace('  body: String\n}', '  body: String\n  verified: Boolean\n}'),
  {
    body: { label: '42' },
  },
);

await project('order-events', 'Order events', 'What the order service publishes to Kafka.');
await upload('order-events', 'asyncapi.yaml', await example('asyncapi/order-events-v1.yaml'));

const uses = (service, ...operations) => ({ service, ...(operations.length > 0 && { operations }) });
await project('storefront', 'Storefront', 'Server-side rendering for the shop.', {
  dependsOn: [uses('catalog'), uses('orders', 'GET /orders*')],
});
await project('mobile-gateway', 'Mobile gateway', 'Aggregates APIs for the apps.', {
  dependsOn: [uses('payments'), uses('storefront')],
});

const { items } = await fetch(`${url}/api/v1/projects/orders/comparisons?kind=candidate`, {
  headers: { authorization: `Bearer ${admin}` },
}).then((r) => r.json());
const { report } = await fetch(`${url}/api/v1/projects/orders/comparisons/${items[0].id}`, {
  headers: { authorization: `Bearer ${admin}` },
}).then((r) => r.json());
const deprecated = report.changes.find((c) => c.ruleId === 'deprecated-endpoint-removed');
await send(admin, 'POST', '/projects/orders/ignore-rules', {
  match: { id: deprecated.id },
  reason: 'Deprecated since March. The gateway logs show no calls in the last 60 days.',
  expires: '2027-03-31',
});
await send(admin, 'POST', `/projects/orders/comparisons/${items[0].id}/evaluate`, {});
await send(admin, 'PATCH', '/team', {
  settings: {
    customRules: [
      {
        id: 'internal-endpoints',
        match: { operation: '* /internal/*' },
        set: { compatibility: 'compatible' },
        reason: 'Internal endpoints are deployed together with their only client.',
      },
    ],
  },
});

console.log(
  `\nDashboard: ${url}\nToken:     ${admin}\n\nThe data is lost when the process ends. Press Ctrl+C to stop.`,
);
