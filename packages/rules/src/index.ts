import type { ApiComparePlugin } from '@apicompare/core';
import { defaultPolicies } from './policies.js';
import { defaultRules } from './rules.js';

export * from './policies.js';
export { defaultRules } from './rules.js';

export const rulesPlugin: ApiComparePlugin = {
  name: '@apicompare/rules',
  rules: [...defaultRules],
  policies: [...defaultPolicies],
};
