import { existsSync, globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { type ConfigInput, Project } from '@apicompare/sdk';
import { expect, it } from 'vitest';
import { parse } from 'yaml';

const root = path.resolve(import.meta.dirname, '..');
const read = (file: string): string => readFileSync(path.join(root, file), 'utf8');
const files = globSync(
  ['*.md', 'docs/*.md', 'packages/*/README.md', '.github/*.md', '.changeset/README.md'],
  {
    cwd: root,
  },
).sort();

const withoutCode = (text: string): string => text.replace(/^( *)(```+)[\s\S]*?^\1\2$/gm, '');

/** The anchors GitHub gives to headings. */
function anchors(file: string): Set<string> {
  const headings = withoutCode(read(file)).matchAll(/^#+ (.+)$/gm);
  return new Set(
    [...headings].map(([, title]) =>
      title!
        .toLowerCase()
        .replace(/[^\p{L}\p{N} _-]/gu, '')
        .replaceAll(' ', '-'),
    ),
  );
}

const blocks = (file: string, language: string): string[] =>
  [...read(file).matchAll(new RegExp(`^\`\`\`${language}\\n([\\s\\S]*?)^\`\`\`$`, 'gm'))].map(
    ([, code]) => code!,
  );

type Step = { uses?: string; with?: object };

/** All objects anywhere in a YAML document that look like a step of a workflow. */
function steps(value: unknown): Step[] {
  if (typeof value !== 'object' || value === null) return [];
  return [...('uses' in value ? [value as Step] : []), ...Object.values(value).flatMap(steps)];
}

it.each(files)('%s has no dead links', (file) => {
  const own = /^https:\/\/github\.com\/Ethdia27\/API-Compare\/(?:blob|tree)\/main\/(.*)$/;
  const dead = [...withoutCode(read(file)).matchAll(/\]\(<?([^)>\s]+)>?\)/g)]
    .map(([, link]) => link!)
    .filter((link) => {
      const absolute = own.exec(link)?.[1];
      if (absolute === undefined && /^[a-z]+:/.test(link)) return false;
      const [target = '', anchor] = (absolute ?? link).split('#');
      const relative = absolute === undefined ? path.join(path.dirname(file), target) : target;
      const resolved = target === '' ? file : relative;
      if (!existsSync(path.join(root, resolved))) return true;
      return anchor !== undefined && resolved.endsWith('.md') && !anchors(resolved).has(anchor);
    });
  expect(dead).toEqual([]);
});

it('every configuration in the documentation is valid', async () => {
  const snippets = files
    .flatMap((file) => blocks(file, 'yaml'))
    .map((code) => parse(code) as Partial<ConfigInput>)
    // Workflows have other keys, and excerpts of them are lists of steps.
    .filter((c) => !Array.isArray(c) && !('jobs' in c) && !('api' in c));
  expect(snippets.length).toBeGreaterThan(8);
  for (const { plugins: _, services = [], ...snippet } of snippets) {
    // An excerpt may depend on services it does not show.
    const names = new Set(
      services.flatMap((s) => (s.dependsOn ?? []).map((d) => (typeof d === 'string' ? d : d.service))),
    );
    const others = [...names, 'other'].map((name) => ({ name, spec: 'openapi.yaml' }));
    const inline = { ...snippet, version: 1 as const, services: [...services, ...others] };
    const loaded = Project.load({ cwd: root, inline });
    await expect(loaded, JSON.stringify(snippet)).resolves.toBeInstanceOf(Project);
  }
});

it('the inputs and outputs of the Action are documented, and no others', () => {
  const action = parse(read('action.yml')) as { inputs: object; outputs: object };
  const section = read('docs/ci.md').split('### Inputs')[1]!.split('### ')[0]!;
  const [table = '', rest = ''] = section.split('\n\nOutputs are ');
  const inputs = [...table.matchAll(/^\| (`[^|]+`) +\|/gm)].flatMap(([, cell]) =>
    [...cell!.matchAll(/`([^`]+)`/g)].map(([, name]) => name!),
  );
  expect(inputs.sort()).toEqual(Object.keys(action.inputs).sort());
  const outputs = Object.keys(action.outputs).filter((name) => !name.startsWith('report-'));
  expect([...rest.matchAll(/`([^`]+)`/g)].map(([, name]) => name)).toEqual(outputs);

  const used = files
    .flatMap((file) => blocks(file, 'yaml'))
    .flatMap((code) => steps(parse(code)))
    .filter((step) => String(step.uses).startsWith('Ethdia27/API-Compare@'))
    .flatMap((step) => Object.keys(step.with ?? {}));
  expect(used.length).toBeGreaterThan(3);
  expect(used.filter((name) => !(name in action.inputs))).toEqual([]);
});

it('the settings of the server are documented, and no others', () => {
  const documented = [...read('docs/server.md').matchAll(/^\| (`[A-Z_`, ]+`) +\|/gm)].flatMap(([, cell]) =>
    [...cell!.matchAll(/`([A-Z_]+)`/g)].map(([, name]) => name!),
  );
  const known = [...read('packages/server/src/config.ts').matchAll(/^ {2}([A-Z_]+): /gm)].map(
    ([, name]) => name!,
  );
  expect(documented.sort()).toEqual(known.sort());
});

it('the documentation names only rules and commands that exist', async () => {
  const { defaultRules } = await import('@apicompare/rules');
  const count = /(\d+) rules/;
  expect(count.exec(read('docs/rules.md'))?.[1]).toBe(String(defaultRules.length));
  expect(count.exec(read('CHANGELOG.md'))?.[1]).toBe(String(defaultRules.length));

  const scripts = (JSON.parse(read('package.json')) as { scripts: object }).scripts;
  const named = files.flatMap((file) => [...read(file).matchAll(/`pnpm ([\w:]+)/g)].map(([, name]) => name!));
  expect(named.filter((name) => !(name in scripts) && !['exec', 'install'].includes(name))).toEqual([]);
});
