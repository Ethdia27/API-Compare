# @apicompare/openapi

Reads OpenAPI 3.0, OpenAPI 3.1 and Swagger 2.0 for [APICompare](https://github.com/Ethdia27/API-Compare).

`@apicompare/sdk` includes this adapter. On its own, it turns text into a document that `compareDocuments` from
`@apicompare/core` understands:

```ts
import { openApiAdapter } from '@apicompare/openapi';

const document = await openApiAdapter.parse({ content }, {});
```

Documentation: [How comparison works](https://github.com/Ethdia27/API-Compare/blob/main/docs/comparison.md) · [Plugins](https://github.com/Ethdia27/API-Compare/blob/main/docs/plugins.md)

MIT licence
