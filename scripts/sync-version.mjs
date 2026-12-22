// Writes the released version to the places that cannot read it from package.json. Runs after `changeset version`.
import { readFile, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const { version } = JSON.parse(await readFile(new URL('packages/core/package.json', root), 'utf8'));
const file = new URL('packages/core/src/version.ts', root);
const text = await readFile(file, 'utf8');
await writeFile(file, text.replace(/VERSION = '[^']*'/, `VERSION = '${version}'`));
console.log(`The version is ${version}.`);
