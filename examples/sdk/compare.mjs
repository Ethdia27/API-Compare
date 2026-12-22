// Uses the SDK directly: node examples/sdk/compare.mjs
import { ApiCompare, loadFile } from '@apicompare/sdk';

const api = new ApiCompare();
const directory = new URL('../openapi/', import.meta.url).pathname;

const report = await api.compare(
  await loadFile('orders-v1.yaml', { root: directory }),
  await loadFile('orders-v2-breaking.yaml', { root: directory }),
  {
    policy: 'strict',
    thresholds: { maxBreaking: 0, maxRiskScore: 60 },
    ignore: [{ match: { rule: 'endpoint-renamed' }, reason: 'Both paths are served until June.' }],
  },
);

console.log(
  `Passed: ${report.passed}, risk ${report.risk.score}, recommended bump: ${report.version.recommended}`,
);
for (const change of report.changes.filter((c) => c.compatibility === 'breaking' && !c.suppression)) {
  console.log(`- ${change.title} (${change.path})`);
  for (const { explanation } of change.assessments) console.log(`  ${explanation}`);
}
