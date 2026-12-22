import { defineConfig } from 'vitest/config';

const resolve = { conditions: ['@apicompare/source'] };
const ssr = { resolve: { conditions: ['@apicompare/source', 'module', 'node', 'development|production'] } };

export default defineConfig({
  resolve,
  ssr,
  test: {
    projects: [
      {
        resolve,
        ssr,
        test: {
          name: 'unit',
          include: ['packages/*/test/**/*.test.ts', 'tests/**/*.test.ts'],
          exclude: ['**/*.perf.test.ts', '**/*.e2e.test.ts', '**/node_modules/**'],
        },
      },
      {
        resolve,
        ssr,
        test: {
          name: 'perf',
          include: ['tests/**/*.perf.test.ts'],
          testTimeout: 60_000,
          fileParallelism: false,
        },
      },
      {
        resolve,
        ssr,
        // The tests build on each other, like the steps of a person using the dashboard.
        test: {
          name: 'e2e',
          include: ['tests/**/*.e2e.test.ts'],
          testTimeout: 60_000,
          hookTimeout: 60_000,
          bail: 1,
        },
      },
    ],
  },
});
