/** Checks on the repository itself: things that are easy to forget and only show after a release. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { VERSION } from '@apicompare/core';
import { expect, it } from 'vitest';

const root = new URL('../', import.meta.url);
const packages = readdirSync(new URL('packages/', root)).map((directory) => ({
  directory,
  manifest: JSON.parse(readFileSync(new URL(`packages/${directory}/package.json`, root), 'utf8')),
}));

it('all packages share one version, which the code knows', () => {
  expect(new Set(packages.map((p) => p.manifest.version))).toEqual(new Set([VERSION]));
});

it.each(packages)('$directory is ready to be published', ({ directory, manifest }) => {
  expect(manifest).toMatchObject({
    name: `@apicompare/${directory}`,
    license: 'MIT',
    description: expect.any(String),
    repository: { directory: `packages/${directory}` },
    publishConfig: { access: 'public' },
  });
  for (const file of ['README.md', 'LICENSE']) {
    expect(existsSync(new URL(`packages/${directory}/${file}`, root)), file).toBe(true);
  }
});

it('the engine depends on nothing', () => {
  const { manifest } = packages.find((p) => p.directory === 'core')!;
  expect(manifest.dependencies ?? {}).toEqual({});
  const sources = readdirSync(new URL('packages/core/src/', root), { recursive: true, encoding: 'utf8' });
  for (const file of sources.filter((f) => f.endsWith('.ts'))) {
    const text = readFileSync(new URL(`packages/core/src/${file}`, root), 'utf8');
    for (const [, from] of text.matchAll(/^(?:import|export)[^;]*? from '([^']+)'/gms))
      expect(from).toMatch(/^\./);
  }
});
