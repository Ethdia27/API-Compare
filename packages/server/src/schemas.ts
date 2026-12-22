import { COMPATIBILITIES, SEVERITIES } from '@apicompare/core';
import {
  annotationSchema,
  bundleSchema,
  dependencySchema,
  downstreamSchema,
  ignoreRuleSchema,
  matcherSchema,
  policySettingsShape,
  reportSchema,
} from '@apicompare/sdk';
import { z } from 'zod';
import { COMPARISON_KINDS, EVENTS, ROLES } from './db/schema.js';

const isoDate = z.iso.datetime();
const id = z.uuid();
const label = z
  .string()
  .min(1)
  .max(200)
  .refine((text) => text.trim() === text && !/\p{Cc}/u.test(text), { message: 'Not usable as a label.' });

export const slug = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lower-case letters, digits and single dashes.')
  .max(80);

export const settingsSchema = z.strictObject(policySettingsShape).meta({ id: 'Settings' });

export const originSchema = z.strictObject({
  commit: z.string().max(100).optional(),
  branch: z.string().max(300).optional(),
  pullRequest: z.number().int().positive().optional(),
  url: z
    .url({ protocol: /^https?$/ })
    .max(1000)
    .optional(),
});

export const errorSchema = z
  .object({
    error: z.object({ code: z.string(), message: z.string(), details: z.array(z.string()).optional() }),
  })
  .meta({ id: 'Error' });

export const page = <T extends z.ZodType>(item: T) =>
  z.object({
    items: z.array(item),
    next: id.nullable().meta({ description: 'Pass as `before` for the next page.' }),
  });

export const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  before: id.optional(),
});

// --- Access -------------------------------------------------------------------------------------------------

export const roleSchema = z.enum(ROLES);

export const meSchema = z.object({
  name: z.string(),
  role: roleSchema,
  team: z.object({ slug: z.string(), name: z.string() }),
});

export const tokenSchema = z
  .object({
    id,
    name: z.string(),
    role: roleSchema,
    prefix: z.string(),
    expiresAt: isoDate.nullable(),
    lastUsedAt: isoDate.nullable(),
    createdAt: isoDate,
  })
  .meta({ id: 'Token' });

export const createTokenSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  role: roleSchema,
  expiresAt: isoDate.optional(),
});

export const teamSchema = z
  .object({ slug: z.string(), name: z.string(), settings: settingsSchema })
  .meta({ id: 'Team' });

export const updateTeamSchema = z
  .strictObject({ name: z.string().trim().min(1).max(100), settings: settingsSchema })
  .partial();

// --- Projects -----------------------------------------------------------------------------------------------

export const comparisonSummarySchema = z
  .object({
    id,
    project: z.string(),
    kind: z.enum(COMPARISON_KINDS),
    old: z.string(),
    new: z.string(),
    passed: z.boolean(),
    risk: z.object({ score: z.number(), level: z.enum(['none', 'low', 'medium', 'high', 'critical']) }),
    counts: z.object({
      breaking: z.number(),
      risky: z.number(),
      behavioural: z.number(),
      compatible: z.number(),
      suppressed: z.number(),
    }),
    origin: originSchema,
    createdBy: z.string(),
    createdAt: isoDate,
    evaluatedAt: isoDate,
  })
  .meta({ id: 'ComparisonSummary' });

export const comparisonSchema = comparisonSummarySchema
  .extend({ report: reportSchema })
  .meta({ id: 'Comparison' });

export const projectSchema = z
  .object({
    slug: z.string(),
    name: z.string(),
    description: z.string(),
    settings: settingsSchema,
    dependsOn: z.array(dependencySchema),
    baseline: z
      .string()
      .nullable()
      .meta({ description: 'Label of the version candidates are compared with.' }),
    versions: z.number(),
    latest: comparisonSummarySchema.nullable(),
    createdAt: isoDate,
  })
  .meta({ id: 'Project' });

const projectFields = {
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(1000),
  settings: settingsSchema,
  dependsOn: z.array(dependencySchema).max(100),
};

export const createProjectSchema = z.strictObject({
  slug,
  name: projectFields.name,
  description: projectFields.description.optional(),
  settings: projectFields.settings.optional(),
  dependsOn: projectFields.dependsOn.optional(),
});

export const updateProjectSchema = z.strictObject(projectFields).partial();

export const versionSchema = z
  .object({
    label: z.string(),
    title: z.string(),
    apiVersion: z.string(),
    format: z.string(),
    formatVersion: z.string(),
    operations: z.number(),
    types: z.number(),
    problems: z.number().meta({ description: 'Errors found in the specification.' }),
    digest: z.string(),
    baseline: z.boolean(),
    origin: originSchema,
    createdBy: z.string(),
    createdAt: isoDate,
  })
  .meta({ id: 'Version' });

export const createVersionSchema = z.strictObject({
  spec: bundleSchema,
  label: label.optional().meta({ description: 'Defaults to the version stated in the specification.' }),
  baseline: z.boolean().default(true),
  origin: originSchema.default({}),
});

export const createComparisonSchema = z
  .strictObject({
    old: label.optional().meta({ description: 'Label of a stored version. Defaults to the baseline.' }),
    new: label.optional().meta({ description: 'Label of a stored version.' }),
    spec: bundleSchema.optional().meta({ description: 'A specification that is not stored as a version.' }),
    origin: originSchema.default({}),
  })
  .refine((body) => (body.new === undefined) !== (body.spec === undefined), {
    message: 'Give either "new" or "spec".',
  });

export const ignoreRuleInput = ignoreRuleSchema.omit({ approvedBy: true });
export const ignoreRuleOutput = z
  .object({
    id,
    match: matcherSchema,
    reason: z.string(),
    expires: z.string().nullable(),
    link: z.string().nullable(),
    approvedBy: z.string(),
    createdAt: isoDate,
  })
  .meta({ id: 'IgnoreRule' });

export const annotationInput = annotationSchema.omit({ author: true });
export const annotationOutput = z
  .object({
    id,
    match: matcherSchema,
    note: z.string(),
    link: z.string().nullable(),
    author: z.string(),
    createdAt: isoDate,
  })
  .meta({ id: 'Annotation' });

export const ruleSchema = z
  .object({
    id: z.string(),
    summary: z.string(),
    compatibility: z.enum(COMPATIBILITIES),
    severity: z.enum(SEVERITIES),
    direction: z.enum(['input', 'output']).nullable(),
    formats: z.array(z.string()).nullable(),
    codes: z.array(z.string()),
  })
  .meta({ id: 'Rule' });

export const overviewSchema = z.object({
  projects: z.array(projectSchema),
  downstream: z.array(downstreamSchema),
});

// --- Integrations -------------------------------------------------------------------------------------------

export const webhookSchema = z
  .object({
    id,
    name: z.string(),
    type: z.enum(['generic', 'slack']),
    url: z.string(),
    events: z.array(z.enum(EVENTS)),
    active: z.boolean(),
    createdAt: isoDate,
  })
  .meta({ id: 'Webhook' });

export const createWebhookSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  type: z.enum(['generic', 'slack']).default('generic'),
  url: z.url({ protocol: /^https?$/ }).max(2000),
  events: z.array(z.enum(EVENTS)).min(1),
});

export const updateWebhookSchema = createWebhookSchema
  .omit({ type: true })
  .extend({ active: z.boolean() })
  .partial();

export const deliverySchema = z
  .object({
    id,
    event: z.string(),
    status: z.enum(['pending', 'delivered', 'failed']),
    attempts: z.number(),
    responseStatus: z.number().nullable(),
    error: z.string().nullable(),
    createdAt: isoDate,
  })
  .meta({ id: 'Delivery' });

export const auditSchema = z
  .object({
    id,
    actor: z.string(),
    action: z.string(),
    target: z.string(),
    details: z.record(z.string(), z.unknown()),
    createdAt: isoDate,
  })
  .meta({ id: 'AuditEvent' });
