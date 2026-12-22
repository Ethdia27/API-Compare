// Drives the built dashboard in a browser against a real server. Needs "pnpm build" and an installed Chromium.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import {
  connect,
  createApp,
  createInlineEvaluator,
  createTeam,
  createToken,
  readConfig,
} from '@apicompare/server';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, expect, it } from 'vitest';

const example = (file: string) => new URL(`../examples/openapi/${file}`, import.meta.url).pathname;

let app: Awaited<ReturnType<typeof createApp>>;
let connection: Awaited<ReturnType<typeof connect>>;
let browser: Browser;
let page: Page;
let url: string;
const tokens: Record<string, string> = {};
const failures: string[] = [];

beforeAll(async () => {
  if (!existsSync(new URL('../packages/server/public/index.html', import.meta.url))) {
    throw new Error('The dashboard has not been built. Run "pnpm build" first.');
  }
  const config = { ...readConfig({ DATABASE_URL: 'pglite:memory' }), logLevel: 'silent' as const };
  connection = await connect(config.databaseUrl);
  await connection.migrate();
  const team = await createTeam(connection.db, 'Example Shop');
  for (const role of ['admin', 'viewer'] as const) {
    tokens[role] = (await createToken(connection.db, { teamId: team.id, name: `Test ${role}`, role })).token;
  }
  app = await createApp({ config, db: connection.db, evaluator: createInlineEvaluator() });
  await app.listen({ host: '127.0.0.1', port: 0 });
  url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
  page = await browser.newPage();
  page.setDefaultTimeout(5_000);
  page.on('pageerror', (error) => failures.push(String(error)));
  page.on('response', (r) => {
    if (r.status() >= 400 && r.status() !== 401)
      failures.push(`${r.status()} ${r.request().method()} ${r.url()}`);
  });
});

afterAll(async () => {
  await browser?.close();
  await app?.close();
  await connection?.close();
});

const signIn = async (on: Page, role: string): Promise<void> => {
  await on.goto(url);
  await on.getByLabel('Access token').fill(tokens[role]!);
  await on.getByRole('button', { name: 'Sign in' }).click();
  await on.getByRole('heading', { name: 'Projects', exact: true }).waitFor();
};

const upload = async (file: string): Promise<void> => {
  await page.getByRole('button', { name: 'Upload a version' }).click();
  await page.getByLabel('Specification').setInputFiles(example(file));
  await page.getByRole('button', { name: 'Upload', exact: true }).click();
};

it('rejects an unknown token with an explanation', async () => {
  await page.goto(url);
  await page.getByLabel('Access token').fill(`apc_${'x'.repeat(43)}`);
  await page.getByRole('button', { name: 'Sign in' }).click();
  expect(await page.getByRole('alert').textContent()).toMatch(/token/i);
});

it('takes a project from the first upload to an accepted change', async () => {
  await signIn(page, 'admin');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByLabel('Name').fill('Order Service');
  expect(await page.getByLabel('Identifier').inputValue()).toBe('order-service');
  await page.getByRole('button', { name: 'Create project' }).click();

  await upload('orders-v1.yaml');
  await page.getByText('The history starts with the second version.').waitFor();
  await page.getByRole('link', { name: 'Versions' }).click();
  await upload('orders-v2-breaking.yaml');

  await page.getByText('Failed').first().waitFor();
  const before = await page.locator('.changes > li').count();
  expect(before).toBeGreaterThan(10);
  const violation = page.getByText(/breaking changes found, none allowed/);
  const text = await violation.textContent();

  const removed = page.locator('.changes > li', { hasText: 'changed type from integer to string' }).first();
  await removed.locator('.change-head').click();
  await removed.getByText('Clients').first().waitFor();
  await removed.getByRole('button', { name: 'Accept', exact: true }).click();
  await page.getByLabel('Reason').fill('Every client has been migrated.');
  await page.getByRole('dialog').getByRole('button', { name: 'Accept', exact: true }).click();
  await page.getByRole('button', { name: /^Accepted/ }).waitFor();
  await expect.poll(() => violation.textContent()).not.toBe(text);

  await page.getByRole('button', { name: 'By endpoint' }).click();
  await page.locator('.endpoints button', { hasText: 'GET /orders' }).first().click();
  expect(await page.locator('.changes > li').count()).toBeGreaterThan(0);

  await page.getByRole('searchbox').fill('no such change');
  await page.getByText('No change matches').waitFor();

  const download = page.waitForEvent('download');
  await page.getByText('Download').click();
  await page.getByRole('link', { name: 'SARIF' }).click();
  expect(JSON.parse(await readFile((await (await download).path())!, 'utf8')).version).toBe('2.1.0');
});

it('applies rules and settings to the project', async () => {
  await page.goto(`${url}/projects/order-service/rules`);
  await page.getByRole('searchbox').fill('endpoint-renamed');
  const select = page.getByLabel('Classification of endpoint-renamed');
  await select.selectOption('compatible');
  await expect.poll(() => select.inputValue()).toBe('compatible');

  await page.getByRole('button', { name: 'Add a rule' }).click();
  await page.getByRole('textbox', { name: 'Name' }).fill('customers');
  await page.getByRole('dialog').getByLabel('Field').selectOption('type');
  await page.getByRole('textbox', { name: 'Type' }).fill('Customer');
  await page.getByLabel('Classify as').selectOption('risky');
  await page.getByLabel('Reason').fill('Only our own apps read customers.');
  await page.getByRole('button', { name: 'Save rule' }).click();
  await page.getByRole('cell', { name: /customers/ }).waitFor();

  await page.getByRole('link', { name: 'Settings' }).last().click();
  await page.getByLabel('Breaking changes allowed').fill('500');
  await page.locator('form').last().getByRole('button', { name: 'Save' }).click();
  await page.getByText('Saved.').waitFor();

  await page.getByRole('link', { name: 'Comparisons' }).click();
  await page.locator('table a.strong').first().click();
  await page.getByRole('button', { name: 'Evaluate again' }).click();
  await page.getByText('Passed').first().waitFor();
  const kept = await (await page.request.get(`${url}/api/v1/projects/order-service`)).json();
  expect(kept.settings.customRules).toHaveLength(1);
  expect(kept.settings.rules).toEqual({ 'endpoint-renamed': 'compatible' });
});

it('manages tokens and webhooks', async () => {
  await page.goto(`${url}/settings/tokens`);
  await page.getByRole('button', { name: 'Create token' }).click();
  await page.getByLabel('Name').fill('CI');
  await page.getByRole('dialog').getByRole('button', { name: 'Create token' }).click();
  expect(await page.locator('.secret code').textContent()).toMatch(/^apc_/);
  await page.getByRole('button', { name: 'Done' }).click();
  const row = page.getByRole('row', { name: /^CI/ });
  await row.getByRole('button', { name: 'Revoke' }).click();
  await row.waitFor({ state: 'detached' });

  await page.getByRole('link', { name: 'Integrations' }).click();
  await page.getByRole('button', { name: 'Add webhook' }).click();
  await page.getByLabel('Name').fill('Chat');
  await page.getByLabel('Address').fill('https://hooks.example.com/abc');
  await page.getByRole('dialog').getByRole('button', { name: 'Add webhook' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Pause' }).click();
  await page.getByRole('button', { name: 'Resume' }).waitFor();
  await page.getByRole('link', { name: 'Audit log' }).click();
  await page
    .getByRole('cell', { name: /webhook/ })
    .first()
    .waitFor();
});

it('offers a viewer nothing they are not allowed to do', async () => {
  const context = await browser.newContext();
  const viewer = await context.newPage();
  viewer.setDefaultTimeout(5_000);
  await signIn(viewer, 'viewer');
  await viewer.getByRole('link', { name: 'Order Service' }).waitFor();
  expect(await viewer.getByRole('button', { name: 'New project' }).count()).toBe(0);
  await viewer.goto(`${url}/projects/order-service/versions`);
  await viewer.getByText('Baseline', { exact: true }).last().waitFor();
  expect(await viewer.getByRole('button', { name: 'Upload a version' }).count()).toBe(0);
  expect(await viewer.getByRole('button', { name: 'Make baseline' }).count()).toBe(0);
  await context.close();
});

it('produces no script errors or failing requests on the way', () => {
  expect(failures).toEqual([]);
});
