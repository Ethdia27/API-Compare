// Bundles the GitHub Action into one file, because actions are run from the repository without an install step.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));

const { metafile } = await build({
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
  metafile: true,
});

/** The licences of the bundled packages require their texts to accompany the code. */
const packages = new Map();
for (const file of Object.keys(metafile.inputs)) {
  const directory = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file)?.[1];
  if (!directory || packages.has(directory) || !existsSync(path.join(root, directory, 'package.json')))
    continue;
  const { name, version, license } = JSON.parse(
    readFileSync(path.join(root, directory, 'package.json'), 'utf8'),
  );
  const text = readdirSync(path.join(root, directory)).find((f) => /^licen[cs]e/i.test(f));
  if (!text) throw new Error(`${name} has no licence file.`);
  packages.set(directory, {
    title: `${name} ${version} (${license})`,
    text: readFileSync(path.join(root, directory, text), 'utf8').trim(),
  });
}
const sections = [...packages.values()]
  .sort((a, b) => (a.title < b.title ? -1 : 1))
  .map(({ title, text }) => `## ${title}\n\n\`\`\`text\n${text}\n\`\`\`\n`);
writeFileSync(
  path.join(root, 'action/dist/licenses.md'),
  `# Licences of the bundled packages\n\n${sections.join('\n')}`,
);
