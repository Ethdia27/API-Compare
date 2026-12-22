# @apicompare/graphql

Reads GraphQL schemas, in the schema language or as an introspection result, for [APICompare](https://github.com/Ethdia27/API-Compare).

`@apicompare/sdk` includes this adapter. On its own, it turns text into a document that `compareDocuments` from
`@apicompare/core` understands:

```ts
import { graphqlAdapter } from '@apicompare/graphql';

const document = await graphqlAdapter.parse({ content }, {});
```

Documentation: [How comparison works](https://github.com/Ethdia27/API-Compare/blob/main/docs/comparison.md) · [Plugins](https://github.com/Ethdia27/API-Compare/blob/main/docs/plugins.md)

MIT licence
