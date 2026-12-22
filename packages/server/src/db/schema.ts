import type {
  Annotation,
  ChangeMatcher,
  ComparisonReport,
  Compatibility,
  RiskLevel,
  SpecBundle,
  VerdictSettings,
} from '@apicompare/sdk';
import {
  type AnyPgColumn,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

/** Ids are UUIDv7: they sort by creation time, so they double as pagination cursors. */
const id = () => uuid().primaryKey();
const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();

/** Settings as stored: ignore rules and annotations have tables of their own. */
export type StoredSettings = Omit<VerdictSettings, 'ignore' | 'annotations'>;

/** Where a version or comparison came from, as told by the client. Shown, never interpreted. */
export interface Origin {
  commit?: string | undefined;
  branch?: string | undefined;
  pullRequest?: number | undefined;
  url?: string | undefined;
}

export const ROLES = ['viewer', 'publisher', 'editor', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export const teams = pgTable('teams', {
  id: id(),
  slug: text().notNull().unique(),
  name: text().notNull(),
  settings: jsonb().$type<StoredSettings>().notNull().default({}),
  createdAt: createdAt(),
});

export const tokens = pgTable(
  'tokens',
  {
    id: id(),
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    role: text().$type<Role>().notNull(),
    /** SHA-256 of the token. The token has 256 random bits, so a slow hash would add nothing. */
    hash: text().notNull().unique(),
    /** First characters, to tell tokens apart in lists. */
    prefix: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }),
    lastUsedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.teamId)],
);

export const sessions = pgTable('sessions', {
  /** SHA-256 of the cookie value. */
  hash: text().primaryKey(),
  tokenId: uuid()
    .notNull()
    .references(() => tokens.id, { onDelete: 'cascade' }),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
});

export const projects = pgTable(
  'projects',
  {
    id: id(),
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    slug: text().notNull(),
    name: text().notNull(),
    description: text().notNull().default(''),
    settings: jsonb().$type<StoredSettings>().notNull().default({}),
    dependsOn: jsonb()
      .$type<{ service: string; operations?: string[] | undefined }[]>()
      .notNull()
      .default([]),
    baselineId: uuid().references((): AnyPgColumn => versions.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.teamId, t.slug)],
);

export const versions = pgTable(
  'versions',
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references((): AnyPgColumn => projects.id, { onDelete: 'cascade' }),
    label: text().notNull(),
    title: text().notNull(),
    apiVersion: text().notNull(),
    format: text().notNull(),
    formatVersion: text().notNull(),
    operations: integer().notNull(),
    types: integer().notNull(),
    problems: integer().notNull(),
    digest: text().notNull(),
    bundle: jsonb().$type<SpecBundle>().notNull(),
    origin: jsonb().$type<Origin>().notNull().default({}),
    createdBy: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.projectId, t.label)],
);

/**
 * - `release`    a stored version compared with the one before it; created by uploading a version
 * - `candidate`  an unreleased specification compared with the baseline, typically from CI
 * - `manual`     two stored versions chosen by a person
 */
export const COMPARISON_KINDS = ['release', 'candidate', 'manual'] as const;
export type ComparisonKind = (typeof COMPARISON_KINDS)[number];

export const comparisons = pgTable(
  'comparisons',
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    kind: text().$type<ComparisonKind>().notNull(),
    oldVersionId: uuid()
      .notNull()
      .references(() => versions.id, { onDelete: 'cascade' }),
    newVersionId: uuid().references(() => versions.id, { onDelete: 'cascade' }),
    /** Specification of a candidate, kept so that it can be evaluated again after a rule changed. */
    candidate: jsonb().$type<SpecBundle>(),
    oldLabel: text().notNull(),
    newLabel: text().notNull(),
    passed: boolean().notNull(),
    riskScore: integer().notNull(),
    riskLevel: text().$type<RiskLevel>().notNull(),
    counts: jsonb().$type<Record<Compatibility | 'suppressed', number>>().notNull(),
    report: jsonb().$type<ComparisonReport>().notNull(),
    origin: jsonb().$type<Origin>().notNull().default({}),
    createdBy: text().notNull(),
    createdAt: createdAt(),
    evaluatedAt: createdAt(),
  },
  (t) => [index().on(t.projectId, t.id)],
);

export const ignoreRules = pgTable(
  'ignore_rules',
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    match: jsonb().$type<ChangeMatcher>().notNull(),
    reason: text().notNull(),
    expires: text(),
    link: text(),
    /** Name of the token that created the rule, which is who approved the exception. */
    approvedBy: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.projectId)],
);

export const annotations = pgTable(
  'annotations',
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    match: jsonb().$type<ChangeMatcher>().notNull(),
    note: text().$type<Annotation['note']>().notNull(),
    link: text(),
    author: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.projectId)],
);

export const EVENTS = [
  'version.created',
  'baseline.changed',
  'comparison.passed',
  'comparison.failed',
] as const;
export type EventName = (typeof EVENTS)[number];

export const webhooks = pgTable(
  'webhooks',
  {
    id: id(),
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    type: text().$type<'generic' | 'slack'>().notNull(),
    url: text().notNull(),
    events: text().array().$type<EventName[]>().notNull(),
    /** Needed in clear text to sign deliveries. Never returned after creation. */
    secret: text().notNull(),
    active: boolean().notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.teamId)],
);

export const deliveries = pgTable(
  'deliveries',
  {
    id: id(),
    webhookId: uuid()
      .notNull()
      .references(() => webhooks.id, { onDelete: 'cascade' }),
    event: text().notNull(),
    payload: jsonb().$type<unknown>().notNull(),
    status: text().$type<'pending' | 'delivered' | 'failed'>().notNull().default('pending'),
    attempts: integer().notNull().default(0),
    responseStatus: integer(),
    error: text(),
    nextAttemptAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.status, t.nextAttemptAt), index().on(t.webhookId, t.id)],
);

/** Who changed what decides about verdicts. Entries are never updated. */
export const auditEvents = pgTable(
  'audit_events',
  {
    id: id(),
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    actor: text().notNull(),
    action: text().notNull(),
    target: text().notNull(),
    details: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.teamId, t.id)],
);
