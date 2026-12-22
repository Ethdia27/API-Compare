# @apicompare/core

The engine of [APICompare](https://github.com/Ethdia27/API-Compare): a format-neutral representation of APIs, the comparison, the rule engine, risk scores and thresholds. It has no dependencies, does no I/O and runs in browsers.

Most people want [`@apicompare/sdk`](https://github.com/Ethdia27/API-Compare/tree/main/packages/sdk) or
[`@apicompare/cli`](https://github.com/Ethdia27/API-Compare/tree/main/packages/cli) instead. Use this package directly to write a plugin, or to compare
documents in an environment without a file system.

```ts
import { compareDocuments, createDocument, createOperation } from '@apicompare/core';
import { defaultRules } from '@apicompare/rules';

const before = createDocument({
  format: 'example',
  formatVersion: '1',
  operations: [createOperation({ id: 'GET /a', kind: 'http', label: 'GET /a', group: '/a' })],
});
const after = createDocument({ format: 'example', formatVersion: '1' });
const report = compareDocuments(before, after, { rules: defaultRules });
console.log(report.changes[0].title);
```

Documentation: [Architecture](https://github.com/Ethdia27/API-Compare/blob/main/docs/architecture.md) · [Plugins](https://github.com/Ethdia27/API-Compare/blob/main/docs/plugins.md)

MIT licence
