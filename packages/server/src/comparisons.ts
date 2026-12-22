import type { ComparisonReport, SpecBundle } from '@apicompare/sdk';
import { and, count, desc, eq, inArray, ne } from 'drizzle-orm';
import { audit, effectiveSettings, type Identity, type Project, type Services } from './context.js';
import {
  type ComparisonKind,
  comparisons,
  type EventName,
  type Origin,
  projects,
  versions,
} from './db/schema.js';
import { conflict, notFound } from './errors.js';
import { newId } from './ids.js';

/** Everything except the report and the candidate specification, which can be large. */
export const summaryColumns = {
  id: comparisons.id,
  kind: comparisons.kind,
  oldLabel: comparisons.oldLabel,
  newLabel: comparisons.newLabel,
  passed: comparisons.passed,
  riskScore: comparisons.riskScore,
  riskLevel: comparisons.riskLevel,
  counts: comparisons.counts,
  origin: comparisons.origin,
  createdBy: comparisons.createdBy,
  createdAt: comparisons.createdAt,
  evaluatedAt: comparisons.evaluatedAt,
};

type SummaryRow = Pick<typeof comparisons.$inferSelect, keyof typeof summaryColumns>;

export function presentComparison(row: SummaryRow, project: string) {
  return {
    id: row.id,
    project,
    kind: row.kind,
    old: row.oldLabel,
    new: row.newLabel,
    passed: row.passed,
    risk: { score: row.riskScore, level: row.riskLevel },
    counts: row.counts,
    origin: row.origin,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    evaluatedAt: row.evaluatedAt.toISOString(),
  };
}

const verdictColumns = (report: ComparisonReport) => ({
  passed: report.passed,
  riskScore: Math.round(report.risk.score),
  riskLevel: report.risk.level,
  counts: { ...report.summary.compatibility, suppressed: report.summary.suppressed },
  report,
});

export async function findVersion(services: Services, project: Project, label: string) {
  const [version] = await services.db
    .select()
    .from(versions)
    .where(and(eq(versions.projectId, project.id), eq(versions.label, label)));
  if (!version) throw notFound(`Version "${label}"`);
  return version;
}

interface CompareInput {
  kind: ComparisonKind;
  before: typeof versions.$inferSelect;
  after: { version: typeof versions.$inferSelect } | { bundle: SpecBundle };
  origin: Origin;
}

export async function runComparison(
  services: Services,
  identity: Identity,
  project: Project,
  { kind, before, after, origin }: CompareInput,
) {
  const settings = await effectiveSettings(services.db, project);
  const bundle = 'version' in after ? after.version.bundle : after.bundle;
  const report = await services.evaluator.compare(before.bundle, bundle, settings);
  const newLabel =
    'version' in after
      ? after.version.label
      : origin.pullRequest
        ? `#${origin.pullRequest}`
        : (origin.branch ?? origin.commit?.slice(0, 12) ?? (report.new.version || 'candidate'));
  const [row] = await services.db
    .insert(comparisons)
    .values({
      id: newId(),
      projectId: project.id,
      kind,
      oldVersionId: before.id,
      newVersionId: 'version' in after ? after.version.id : null,
      candidate: 'version' in after ? null : after.bundle,
      oldLabel: before.label,
      newLabel,
      origin,
      createdBy: identity.name,
      ...verdictColumns(report),
    })
    .returning();
  await announce(services, identity, project, row!, report);
  return { row: row!, report };
}

/** Applies the current rules and exceptions to a stored comparison. */
export async function reevaluate(services: Services, identity: Identity, project: Project, id: string) {
  const [row] = await services.db
    .select()
    .from(comparisons)
    .where(and(eq(comparisons.id, id), eq(comparisons.projectId, project.id)));
  if (!row) throw notFound('The comparison');
  const ids = [row.oldVersionId, ...(row.newVersionId === null ? [] : [row.newVersionId])];
  const stored = await services.db.select().from(versions).where(inArray(versions.id, ids));
  const before = stored.find((v) => v.id === row.oldVersionId)?.bundle;
  const after = row.candidate ?? stored.find((v) => v.id === row.newVersionId)?.bundle;
  if (!before || !after) throw conflict('A version this comparison is based on no longer exists.');
  const settings = await effectiveSettings(services.db, project);
  const report = await services.evaluator.compare(before, after, settings);
  const [updated] = await services.db
    .update(comparisons)
    .set({ ...verdictColumns(report), evaluatedAt: new Date() })
    .where(eq(comparisons.id, id))
    .returning();
  if (updated!.passed !== row.passed) {
    await audit(services.db, identity, 'comparison.reevaluated', `${project.slug}/${id}`, {
      passed: { from: row.passed, to: updated!.passed },
    });
    await announce(services, identity, project, updated!, report);
  }
  return { row: updated!, report };
}

async function announce(
  services: Services,
  identity: Identity,
  project: Project,
  row: typeof comparisons.$inferSelect,
  report: ComparisonReport,
): Promise<void> {
  const event: EventName = report.passed ? 'comparison.passed' : 'comparison.failed';
  const { breaking, risky } = report.summary.compatibility;
  const verdict = report.passed ? 'passed' : 'failed';
  await services.webhooks.emit(identity.teamId, {
    event,
    team: identity.team.slug,
    message:
      `${project.name} ${row.oldLabel} → ${row.newLabel} ${verdict}: ` +
      `${breaking} breaking, ${risky} to review, risk ${row.riskScore}/100.`,
    ...linkTo(services, `/projects/${project.slug}/comparisons/${row.id}`),
    data: {
      comparison: presentComparison(row, project.slug),
      violations: report.violations,
      changes: report.changes
        .filter((c) => c.suppression === undefined && c.compatibility === 'breaking')
        .slice(0, 20)
        .map(({ id, ruleId, title, path, severity }) => ({ id, ruleId, title, path, severity })),
    },
  });
}

export function linkTo({ config }: Services, path: string): { url?: string } {
  return config.publicUrl === undefined ? {} : { url: `${config.publicUrl}${path}` };
}

/** Stores a version and compares it with the one uploaded before it. */
export async function addVersion(
  services: Services,
  identity: Identity,
  project: Project,
  input: {
    bundle: SpecBundle;
    digest: string;
    label?: string | undefined;
    baseline: boolean;
    origin: Origin;
  },
) {
  const { db } = services;
  const facts = await services.evaluator.describe(input.bundle);
  const label = input.label ?? facts.apiVersion;
  if (label === '') throw conflict('The specification states no version, so a label is required.');
  const [existing] = await db
    .select()
    .from(versions)
    .where(and(eq(versions.projectId, project.id), eq(versions.label, label)));
  if (existing && existing.digest !== input.digest) {
    throw conflict(
      `Version "${label}" already exists with different content. Released versions do not change.`,
    );
  }
  let version = existing;
  if (!version) {
    const inserted = await db
      .insert(versions)
      .values({
        id: newId(),
        projectId: project.id,
        label,
        ...facts,
        digest: input.digest,
        bundle: { ...input.bundle, format: input.bundle.format ?? facts.format },
        origin: input.origin,
        createdBy: identity.name,
      })
      .onConflictDoNothing()
      .returning();
    version = inserted[0];
    if (!version) throw conflict(`Version "${label}" was uploaded by someone else at the same time.`);
  }
  if (input.baseline && project.baselineId !== version.id) {
    await setBaseline(services, identity, project, version);
  }
  let comparison: Awaited<ReturnType<typeof runComparison>> | undefined;
  if (!existing) {
    await services.webhooks.emit(identity.teamId, {
      event: 'version.created',
      team: identity.team.slug,
      message: `${project.name} ${label} was uploaded by ${identity.name}.`,
      ...linkTo(services, `/projects/${project.slug}`),
      data: { project: project.slug, version: label, apiVersion: facts.apiVersion, origin: input.origin },
    });
    const [previous] = await db
      .select()
      .from(versions)
      .where(and(eq(versions.projectId, project.id), ne(versions.id, version.id)))
      .orderBy(desc(versions.id))
      .limit(1);
    if (previous && previous.format === version.format) {
      comparison = await runComparison(services, identity, project, {
        kind: 'release',
        before: previous,
        after: { version },
        origin: input.origin,
      });
    }
  }
  return { version, created: !existing, comparison };
}

export async function setBaseline(
  services: Services,
  identity: Identity,
  project: Project,
  version: Pick<typeof versions.$inferSelect, 'id' | 'label'>,
): Promise<void> {
  await services.db.update(projects).set({ baselineId: version.id }).where(eq(projects.id, project.id));
  await audit(services.db, identity, 'baseline.changed', project.slug, { label: version.label });
  await services.webhooks.emit(identity.teamId, {
    event: 'baseline.changed',
    team: identity.team.slug,
    message: `${identity.name} made ${version.label} the baseline of ${project.name}.`,
    ...linkTo(services, `/projects/${project.slug}`),
    data: { project: project.slug, baseline: version.label },
  });
}

/** Adds counts, the baseline label and the latest comparison to project rows, with one query for each. */
export async function presentProjects({ db }: Services, rows: readonly Project[]) {
  if (rows.length === 0) return [];
  const ids = rows.map((p) => p.id);
  const baselineIds = rows.flatMap((p) => p.baselineId ?? []);
  const [counts, baselines, latest] = await Promise.all([
    db
      .select({ projectId: versions.projectId, versions: count() })
      .from(versions)
      .where(inArray(versions.projectId, ids))
      .groupBy(versions.projectId),
    baselineIds.length === 0
      ? []
      : db
          .select({ id: versions.id, label: versions.label })
          .from(versions)
          .where(inArray(versions.id, baselineIds)),
    db
      .selectDistinctOn([comparisons.projectId], { projectId: comparisons.projectId, ...summaryColumns })
      .from(comparisons)
      .where(inArray(comparisons.projectId, ids))
      .orderBy(comparisons.projectId, desc(comparisons.id)),
  ]);
  return rows.map((p) => {
    const comparison = latest.find((c) => c.projectId === p.id);
    return {
      slug: p.slug,
      name: p.name,
      description: p.description,
      settings: p.settings,
      dependsOn: p.dependsOn,
      baseline: baselines.find((b) => b.id === p.baselineId)?.label ?? null,
      versions: counts.find((c) => c.projectId === p.id)?.versions ?? 0,
      latest: comparison ? presentComparison(comparison, p.slug) : null,
      createdAt: p.createdAt.toISOString(),
    };
  });
}
