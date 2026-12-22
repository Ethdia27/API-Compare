# @apicompare/protobuf

Reads Protocol Buffers definitions for [APICompare](https://github.com/Ethdia27/API-Compare): proto2, proto3 and editions.

`@apicompare/sdk` includes this adapter. On its own, it turns text into a document that `compareDocuments` from
`@apicompare/core` understands:

```ts
import { protobufAdapter } from '@apicompare/protobuf';

const document = await protobufAdapter.parse({ content }, {});
```

Documentation: [How comparison works](https://github.com/Ethdia27/API-Compare/blob/main/docs/comparison.md) · [Plugins](https://github.com/Ethdia27/API-Compare/blob/main/docs/plugins.md)

MIT licence
