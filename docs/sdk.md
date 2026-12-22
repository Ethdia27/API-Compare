# SDK

`@apicompare/sdk` runs in Node.js 22.12 or later and contains type definitions. It exports everything from
`@apicompare/core` too.

## Comparing

```ts
import { ApiCompare, loadFile, loadFromGit } from '@apicompare/sdk';

const api = new ApiCompare();
const report = await api.compare(await loadFromGit('main', 'openapi.yaml'), await loadFile('openapi.yaml'), {
  policy: 'strict',
  thresholds: { maxRiskScore: 40 },
});

if (!report.passed) {
  for (const { message } of report.violations) console.error(message);
}
```

An instance only holds its [plugins](plugins.md), given as `new ApiCompare({ plugins })`, so one can be used for any
number of comparisons at the same time. `compareSpecs(old, new, options)` does the same with a shared instance.

A specification can be given as

- the result of `loadFile(path | url, { root, allowRemote, importRoots })` or `loadFromGit(ref, path, options)`,
- text, or `{ uri, content }`, where the name helps to recognise the format,
- `{ uri, content, files }` with the text of every file it refers to,
- a document returned by `api.parse()`, which is worthwhile when you compare one version with many.

The options are the settings of the [configuration file](configuration.md): `policy`, `rules`, `customRules`, `ignore`,
`annotations`, `thresholds`, `risk`, `strict` and `includeDocumentation`.

Invalid input is reported as `SpecParseError`, whose `diagnostics` list every problem with its position. Two documents of
different formats lead to a `ComparisonError`.

## Reports

`report` is plain JSON. The most important parts:

```ts
report.passed; // no threshold was exceeded
report.violations; // the thresholds that were
report.summary.compatibility; // { breaking: 14, risky: 4, … }
report.risk; // { score, level, explanation, contributions }
report.version; // { recommended: 'major', declared: 'minor', sufficient: false, … }
report.notices; // for example exceptions that have expired

for (const change of report.changes) {
  change.id; // the same for the same change in every comparison
  change.ruleId;
  change.compatibility;
  change.severity;
  change.title;
  change.assessments; // verdict and explanation for requests and responses
  change.affectedOperations;
  change.risk.factors;
  change.suppression; // set when an exception applies
}
```

`reportSchema` validates a report read from a file, and `reportJsonSchema()` describes the format for other languages.
`schemaVersion` changes when a field is removed or changes its meaning.

`renderReport(report, 'html')` from `@apicompare/reporters` produces the other formats. That package works in browsers, like
`@apicompare/core` and `@apicompare/rules`.

## Projects

`Project` gives access to everything a configuration file describes:

```ts
import { Project } from '@apicompare/sdk';

const project = await Project.load({ cwd: 'path/to/repository' });
const { report } = await project.check({ services: ['orders'] });
report.downstream; // consumers affected by the changes
await project.saveVersion((await project.services())[0]!);
```

`Project.load({ inline: { version: 1, services: [...] } })` works without a file.

## Server

```ts
import { ApiCompareClient } from '@apicompare/sdk';

const client = new ApiCompareClient({
  url: 'https://apicompare.example.com',
  token: process.env.APICOMPARE_TOKEN!,
});
const result = await client.compare('orders', { spec: { uri: 'openapi.yaml', content, files: {} } });
```

`api.bundle(source, context)` collects a specification and the files it refers to for sending.
