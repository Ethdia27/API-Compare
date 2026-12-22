# @apicompare/json-schema

Reads JSON Schema for [APICompare](https://github.com/Ethdia27/API-Compare), draft 4 to 2020-12. Also contains the schema conversion that the adapters for OpenAPI and AsyncAPI share.

`@apicompare/sdk` includes this adapter. On its own, it turns text into a document that `compareDocuments` from
`@apicompare/core` understands:

```ts
import { jsonSchemaAdapter } from '@apicompare/json-schema';

const document = await jsonSchemaAdapter.parse({ content }, {});
```

Documentation: [How comparison works](https://github.com/Ethdia27/API-Compare/blob/main/docs/comparison.md) · [Plugins](https://github.com/Ethdia27/API-Compare/blob/main/docs/plugins.md)

MIT licence
