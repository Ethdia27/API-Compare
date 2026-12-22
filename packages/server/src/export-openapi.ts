import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { readConfig } from './config.js';
import type { Database } from './db/index.js';
import { createInlineEvaluator } from './evaluator.js';

/** Writes the API description that CI compares with the one of the last release. No database is involved. */
const app = await createApp({
  config: { ...readConfig({ DATABASE_URL: 'pglite:memory' }), logLevel: 'silent' },
  db: {} as Database,
  evaluator: createInlineEvaluator(),
  dashboard: '/nonexistent',
});
// Preparing the instance collects the routes. It is not `ready()`, which would start background work.
await app.after();
const target = process.argv[2] ?? fileURLToPath(new URL('../openapi.json', import.meta.url));
await app.ready();
await writeFile(target, `${JSON.stringify(app.swagger(), null, 2)}\n`);
await app.close();
