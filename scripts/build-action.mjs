// Bundles the GitHub Action into one file, because actions are run from the repository without an install step.
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));

await build({
  absWorkingDir: root,
  entryPoints: ['action/index.ts'],
  outfile: 'action/dist/index.mjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  conditions: ['@apicompare/source'],
  // Readable output makes reviews of dependency updates possible.
  minify: false,
  legalComments: 'inline',
  charset: 'utf8',
  // Some dependencies are CommonJS and call `require` for built-in modules.
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);",
  },
  logLevel: 'info',
});
