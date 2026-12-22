# @apicompare/asyncapi

Reads AsyncAPI 2 and 3 for [APICompare](https://github.com/Ethdia27/API-Compare).

`@apicompare/sdk` includes this adapter. On its own, it turns text into a document that `compareDocuments` from
`@apicompare/core` understands:

```ts
import { asyncApiAdapter } from '@apicompare/asyncapi';

const document = await asyncApiAdapter.parse({ content }, {});
```

Documentation: [How comparison works](https://github.com/Ethdia27/API-Compare/blob/main/docs/comparison.md) · [Plugins](https://github.com/Ethdia27/API-Compare/blob/main/docs/plugins.md)

MIT licence
