// Copies the compiled dashboard into the server package, which serves it and is published with it.
import { cp, rm, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../apps/dashboard/dist', import.meta.url));
const target = fileURLToPath(new URL('../packages/server/public', import.meta.url));

await stat(source).catch(() => {
  console.error('The dashboard has not been built. Run "pnpm --filter @apicompare/dashboard build" first.');
  process.exit(1);
});
await rm(target, { recursive: true, force: true });
await cp(source, target, { recursive: true });
