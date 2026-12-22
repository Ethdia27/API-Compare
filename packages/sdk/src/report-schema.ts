import {
  CATEGORIES,
  COMPATIBILITIES,
  type ComparisonReport,
  type JsonValue,
  SEVERITIES,
  type WorkspaceReport,
} from '@apicompare/core';
import { z } from 'zod';

const text = z.string();
const count = z.number().int().min(0);
const compatibility = z.enum(COMPATIBILITIES);
const severity = z.enum(SEVERITIES);
const direction = z.enum(['input', 'output']);
const bump = z.enum(['major', 'minor', 'patch', 'none']);
const riskLevel = z.enum(['none', 'low', 'medium', 'high', 'critical']);

/** Any JSON value. Kept opaque in generated schemas, because it carries fragments of specifications. */
const json = z.custom<JsonValue>((value) => value !== undefined).meta({ description: 'Any JSON value.' });

const diagnosticSchema = z.object({
  severity: z.enum(['error', 'warning', 'info']),
  code: text,
  message: text,
  pointer: text.exactOptional(),
  line: z.number().exactOptional(),
});

const documentSchema = z.object({
  title: text,
  version: text,
  format: text,
  formatVersion: text,
  operations: count,
  types: count,
  diagnostics: z.array(diagnosticSchema),
});

const assessmentSchema = z.object({
  ruleId: text,
  compatibility,
  severity,
  explanation: text,
  direction: direction.exactOptional(),
  suggestion: text.exactOptional(),
  overriddenBy: text.exactOptional(),
});

export const changeSchema = z
  .object({
    id: text.meta({ description: 'Stable fingerprint of the change.' }),
    code: text as unknown as z.ZodType<ComparisonReport['changes'][number]['code']>,
    ruleId: text,
    compatibility,
    severity,
    category: z.enum(CATEGORIES),
    title: text,
    explanation: text,
    suggestion: text.exactOptional(),
    location: z.object({
      scope: z.enum(['api', 'operation', 'type']),
      owner: text,
      label: text,
      section: z
        .enum([
          'parameter',
          'request',
          'response',
          'response-header',
          'security',
          'server',
          'security-scheme',
        ])
        .exactOptional(),
      name: text.exactOptional(),
      parameterIn: text.exactOptional(),
      status: text.exactOptional(),
      mediaType: text.exactOptional(),
      path: z.array(text),
    }),
    path: text,
    directions: z.array(direction),
    assessments: z.array(assessmentSchema),
    before: json.exactOptional(),
    after: json.exactOptional(),
    details: z.record(text, json),
    sources: z.object({ old: text.exactOptional(), new: text.exactOptional() }),
    affectedOperations: z.array(z.object({ id: text, label: text, usages: z.array(text), compatibility })),
    risk: z.object({
      score: z.number(),
      factors: z.array(z.object({ factor: text, points: z.number(), reason: text })),
    }),
    suppression: z
      .object({
        reason: text,
        expires: text.exactOptional(),
        approvedBy: text.exactOptional(),
        link: text.exactOptional(),
      })
      .exactOptional(),
    annotations: z.array(z.object({ note: text, author: text.exactOptional(), link: text.exactOptional() })),
  })
  .meta({ id: 'Change' });

const compatibilityCounts = z.object({
  breaking: count,
  risky: count,
  behavioural: count,
  compatible: count,
});

/** Shape of the JSON report. A type-level test keeps it equal to `ComparisonReport`. */
export const reportSchema = z
  .object({
    schemaVersion: z.literal('1.0'),
    old: documentSchema,
    new: documentSchema,
    policy: text,
    passed: z.boolean(),
    violations: z.array(z.object({ threshold: text, limit: json, actual: json, message: text })),
    summary: z.object({
      total: count,
      compatibility: compatibilityCounts,
      severity: z.object({ critical: count, high: count, medium: count, low: count, info: count }),
      category: z.partialRecord(z.enum(CATEGORIES), count) as unknown as z.ZodType<
        ComparisonReport['summary']['category']
      >,
      suppressed: count,
      operations: z.object({
        added: count,
        removed: count,
        renamed: count,
        changed: count,
        unchanged: count,
      }),
    }),
    risk: z.object({
      score: z.number(),
      level: riskLevel,
      explanation: text,
      contributions: z.array(
        z.object({ changeId: text, title: text, path: text, score: z.number(), contribution: z.number() }),
      ),
    }),
    version: z.object({
      recommended: bump,
      declared: bump.exactOptional(),
      sufficient: z.boolean().exactOptional(),
      explanation: text,
    }),
    changes: z.array(changeSchema),
    notices: z.array(text),
  })
  .meta({ id: 'ComparisonReport' });

export const downstreamSchema = z.object({
  provider: text,
  consumer: text,
  changes: z.array(text),
  worst: compatibility,
  indirect: z.array(text),
});

export const workspaceReportSchema = z.object({
  schemaVersion: z.literal('1.0'),
  kind: z.literal('workspace'),
  passed: z.boolean(),
  summary: z.object({
    services: count,
    failed: count,
    compatibility: compatibilityCounts,
    suppressed: count,
    risk: z.object({ score: z.number(), level: riskLevel, service: text.exactOptional() }),
  }),
  services: z.array(
    z.object({
      name: text,
      status: z.enum(['compared', 'new', 'failed']),
      spec: text.exactOptional(),
      baseline: text.exactOptional(),
      report: reportSchema.exactOptional(),
      message: text.exactOptional(),
    }),
  ),
  downstream: z.array(downstreamSchema),
});

type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const _same: [
  Equal<z.output<typeof reportSchema>, ComparisonReport>,
  Equal<z.output<typeof workspaceReportSchema>, WorkspaceReport>,
] = [true, true];
void _same;

/** JSON Schema of the JSON reports. */
export function reportJsonSchema(): unknown {
  return z.toJSONSchema(z.union([reportSchema, workspaceReportSchema]), { unrepresentable: 'any' });
}
