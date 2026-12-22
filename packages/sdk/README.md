# @apicompare/sdk

Compare API versions from TypeScript. Finds breaking changes in OpenAPI, Swagger, GraphQL, Protocol Buffers, JSON Schema and AsyncAPI. Part of [APICompare](https://github.com/Ethdia27/API-Compare).

```ts
import { compareSpecs, loadFile } from '@apicompare/sdk';

const report = await compareSpecs(await loadFile('v1.yaml'), await loadFile('v2.yaml'));
if (!report.passed) process.exitCode = 1;
for (const change of report.changes) console.log(change.compatibility, change.title);
```

Documentation: [SDK](https://github.com/Ethdia27/API-Compare/blob/main/docs/sdk.md) · [Configuration](https://github.com/Ethdia27/API-Compare/blob/main/docs/configuration.md) · [Plugins](https://github.com/Ethdia27/API-Compare/blob/main/docs/plugins.md)

MIT licence
