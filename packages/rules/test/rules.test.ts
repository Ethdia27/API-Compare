import { CATEGORIES, CHANGE_CODES, COMPATIBILITIES, SEVERITIES, UNCLASSIFIED_RULE } from '@apicompare/core';
import { describe, expect, it } from 'vitest';
import { defaultRules, defaultPolicies as policies } from '../src/index.js';

describe('the built-in rules', () => {
  it('have unique identifiers that can be used in configuration files and links', () => {
    const ids = defaultRules.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it('describe themselves', () => {
    for (const rule of defaultRules) {
      expect(rule.summary, rule.id).toMatch(/^[A-Z].*\.$/);
      expect(COMPATIBILITIES).toContain(rule.compatibility);
      expect(SEVERITIES).toContain(rule.severity);
      if (rule.category) expect(CATEGORIES).toContain(rule.category);
    }
  });

  it('only refer to changes the engine can find', () => {
    for (const rule of defaultRules) {
      for (const code of rule.codes) expect(CHANGE_CODES, rule.id).toContain(code);
    }
  });

  it('cover every change the engine can find, in both directions', () => {
    // Facts that no condition matches are reported as "unclassified-change", which asks for a review.
    for (const code of CHANGE_CODES) {
      for (const direction of ['input', 'output']) {
        const covered = defaultRules.some(
          (r) => r.codes.includes(code) && (r.direction ?? direction) === direction,
        );
        expect(covered, `${code} (${direction})`).toBe(true);
      }
    }
  });

  it('do not call a severe change compatible', () => {
    for (const rule of defaultRules.filter((r) => r.compatibility === 'compatible')) {
      expect(['info', 'low'], rule.id).toContain(rule.severity);
    }
  });
});

it('policies have unique names and refer to existing rules', () => {
  const names = policies.map((p) => p.name);
  expect(new Set(names).size).toBe(names.length);
  const ids = new Set([UNCLASSIFIED_RULE.id, ...defaultRules.map((r) => r.id)]);
  for (const policy of policies) {
    for (const key of Object.keys(policy.rules ?? {})) {
      if (!key.includes('*')) expect(ids, `${policy.name}: ${key}`).toContain(key);
    }
  }
});
