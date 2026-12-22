import type { Policy } from '@apicompare/core';

export const standardPolicy: Policy = {
  name: 'standard',
  description:
    'The classification each rule documents. A balance between contract theory and what clients do.',
};

export const strictPolicy: Policy = {
  name: 'strict',
  description:
    'For public APIs with unknown clients. Anything that could break a strict or generated client is breaking.',
  rules: {
    'response-enum-value-added': 'breaking',
    'response-field-added-to-closed-type': 'breaking',
    'response-variant-added': 'breaking',
    'response-constraint-relaxed': 'breaking',
    'response-additional-fields-allowed': 'breaking',
    'constraint-changed': 'breaking',
    'unsupported-constraint-changed': 'breaking',
    'parameter-removed': 'breaking',
    'request-field-removed': 'breaking',
    'request-body-removed': 'breaking',
    'error-response-removed': 'breaking',
    'operation-id-changed': { compatibility: 'breaking', severity: 'medium' },
    'server-removed': 'breaking',
    'protobuf-field-renamed': 'breaking',
    'protobuf-reserved-field-removed': 'breaking',
    'protobuf-type-renamed': 'breaking',
    'protobuf-wire-compatible-type-change': 'breaking',
    'enum-value-renamed': 'breaking',
    'unclassified-change': 'breaking',
  },
};

export const lenientPolicy: Policy = {
  name: 'lenient',
  description:
    'For internal APIs whose clients are tolerant readers under the same roof. Only certain failures are breaking.',
  rules: {
    'response-optional-field-removed': 'risky',
    'response-header-removed': 'risky',
    'response-enum-value-added': 'compatible',
    'response-variant-added': 'behavioural',
    'response-constraint-relaxed': 'compatible',
    'response-additional-fields-allowed': 'compatible',
    'response-format-widened': 'risky',
    'request-format-narrowed': 'risky',
    'request-unknown-fields-rejected': 'risky',
    'parameter-removed': 'behavioural',
    'request-field-removed': 'behavioural',
    'operation-id-changed': 'compatible',
    'protobuf-field-renamed': 'behavioural',
    'protobuf-type-renamed': 'behavioural',
  },
};

/** For protobuf APIs that only ever exchange binary messages between independently built services. */
export const wirePolicy: Policy = {
  name: 'protobuf-wire',
  description: 'For protobuf APIs that exchange only binary messages. Names and generated code do not count.',
  rules: {
    'protobuf-field-renamed': 'compatible',
    'protobuf-type-renamed': 'compatible',
    'enum-value-renamed': 'compatible',
    'protobuf-reserved-field-removed': 'compatible',
    'protobuf-enum-value-removed': 'risky',
    'nominal-type-changed': 'risky',
    'nominal-type-renamed': 'compatible',
    'nominal-type-removed': 'risky',
  },
};

export const defaultPolicies: readonly Policy[] = [standardPolicy, strictPolicy, lenientPolicy, wirePolicy];
