import { REPORT_FORMATS, renderReport } from '@apicompare/reporters';
import { combineReports, sortRules } from '@apicompare/sdk';
import { and, asc, desc, eq, inArray, lt } from 'drizzle-orm';
import { z } from 'zod';
import {
  findVersion,
  linkTo,
  presentComparison,
  presentProjects,
  reevaluate,
  runComparison,
  summaryColumns,
} from '../comparisons.js';
import { type App, findProject, identityOf, type Services } from '../context.js';
import { COMPARISON_KINDS, comparisons, projects, versions } from '../db/schema.js';
import { conflict, notFound } from '../errors.js';
import {
  comparisonSchema,
  comparisonSummarySchema,
  createComparisonSchema,
  overviewSchema,
  page,
  pageQuery,
  ruleSchema,
} from '../schemas.js';
import { paginate } from './access.js';

const projectParams = z.object({ project: z.string() });
const comparisonParams = projectParams.extend({ id: z.uuid() });

const CONTENT_TYPES = {
  text: 'text/plain; charset=utf-8',
  json: 'application/json; charset=utf-8',
  html: 'text/html; charset=utf-8',
  markdown: 'text/markdown; charset=utf-8',
  sarif: 'application/sarif+json; charset=utf-8',
  junit: 'application/xml; charset=utf-8',
} as const;

export function comparisonRoutes(app: App, services: Services): void {
  const { db, api } = services;

  app.get(
    '/overview',
    {
      config: { role: 'viewer' },
      schema: {
        tags: ['Projects'],
        summary: 'Latest result of every project, and the consumers affected by them',
        response: { 200: overviewSchema },
      },
    },
    async (request) => {
      const rows = await db
        .select()
        .from(projects)
        .where(eq(projects.teamId, identityOf(request).teamId))
        .orderBy(asc(projects.name));
      const items = await presentProjects(services, rows);
      // Only reports of projects that something depends on are needed to find affected consumers.
      const providers = new Set(rows.flatMap((p) => p.dependsOn.map((d) => d.service)));
      const latest = items.flatMap((p) => (p.latest && providers.has(p.slug) ? [p.latest] : []));
      const reports =
        latest.length === 0
          ? []
          : await db
              .select({ id: comparisons.id, report: comparisons.report })
              .from(comparisons)
              .where(
                inArray(
                  comparisons.id,
                  latest.map((c) => c.id),
                ),
              );
      const { downstream } = combineReports(
        rows.map((project) => {
          const comparison = latest.find((c) => c.project === project.slug);
          const report = reports.find((r) => r.id === comparison?.id)?.report;
          return {
            name: project.slug,
            status: 'compared',
            dependsOn: project.dependsOn.map(({ service, operations }) => ({
              service,
              ...(operations && { operations }),
            })),
            ...(report && { report }),
          };
        }),
      );
      return { projects: items, downstream };
    },
  );

  app.get(
    '/projects/:project/comparisons',
    {
      config: { role: 'viewer' },
      schema: {
        tags: ['Comparisons'],
        summary: 'List comparisons, newest first',
        params: projectParams,
        querystring: pageQuery.extend({ kind: z.enum(COMPARISON_KINDS).optional() }),
        response: { 200: page(comparisonSummarySchema) },
      },
    },
    async (request) => {
      const project = await findProject(db, identityOf(request), request.params.project);
      const { limit, before, kind } = request.query;
      const rows = await db
        .select(summaryColumns)
        .from(comparisons)
        .where(
          and(
            eq(comparisons.projectId, project.id),
            kind === undefined ? undefined : eq(comparisons.kind, kind),
            before === undefined ? undefined : lt(comparisons.id, before),
          ),
        )
        .orderBy(desc(comparisons.id))
        .limit(limit + 1);
      return paginate(rows, limit, (row) => presentComparison(row, project.slug));
    },
  );

  app.post(
    '/projects/:project/comparisons',
    {
      config: { role: 'publisher' },
      schema: {
        tags: ['Comparisons'],
        summary: 'Compare a candidate or a stored version',
        description:
          'Compares with the baseline unless "old" names another version. The verdict follows the settings and ' +
          'exceptions of the project, whatever the caller has configured locally.',
        params: projectParams,
        body: createComparisonSchema,
        response: { 201: comparisonSchema },
      },
    },
    async (request, reply) => {
      const identity = identityOf(request);
      const project = await findProject(db, identity, request.params.project);
      const { old, new: label, spec, origin } = request.body;
      let before: typeof versions.$inferSelect;
      if (old !== undefined) before = await findVersion(services, project, old);
      else {
        if (project.baselineId === null)
          throw conflict('The project has no baseline yet. Upload a version first.');
        [before] = (await db.select().from(versions).where(eq(versions.id, project.baselineId))) as [
          typeof before,
        ];
      }
      const after = spec
        ? { bundle: { ...spec, format: spec.format ?? before.format } }
        : { version: await findVersion(services, project, label!) };
      const { row, report } = await runComparison(services, identity, project, {
        kind: spec ? 'candidate' : 'manual',
        before,
        after,
        origin,
      });
      return reply.status(201).send({ ...presentComparison(row, project.slug), report });
    },
  );

  const findComparison = async (projectId: string, id: string) => {
    const [row] = await db
      .select({ ...summaryColumns, report: comparisons.report })
      .from(comparisons)
      .where(and(eq(comparisons.id, id), eq(comparisons.projectId, projectId)));
    if (!row) throw notFound('The comparison');
    return row;
  };

  app.get(
    '/projects/:project/comparisons/:id',
    {
      config: { role: 'viewer' },
      schema: {
        tags: ['Comparisons'],
        summary: 'Get a comparison with its report',
        params: comparisonParams,
        response: { 200: comparisonSchema },
      },
    },
    async (request) => {
      const project = await findProject(db, identityOf(request), request.params.project);
      const row = await findComparison(project.id, request.params.id);
      return { ...presentComparison(row, project.slug), report: row.report };
    },
  );

  app.get(
    '/projects/:project/comparisons/:id/report',
    {
      config: { role: 'viewer' },
      schema: {
        tags: ['Comparisons'],
        summary: 'Download the report',
        params: comparisonParams,
        querystring: z.object({ format: z.enum(REPORT_FORMATS).default('html') }),
      },
    },
    async (request, reply) => {
      const project = await findProject(db, identityOf(request), request.params.project);
      const row = await findComparison(project.id, request.params.id);
      const { format } = request.query;
      const { url } = linkTo(services, `/projects/${project.slug}/comparisons/${row.id}`);
      const body = renderReport(row.report, format, {
        html: { title: project.name, generatedAt: row.evaluatedAt },
        markdown: url === undefined ? {} : { reportUrl: url },
      });
      const extension = {
        text: 'txt',
        markdown: 'md',
        sarif: 'sarif',
        junit: 'xml',
        html: 'html',
        json: 'json',
      };
      return reply
        .header('content-type', CONTENT_TYPES[format])
        .header('content-disposition', `attachment; filename="${project.slug}-report.${extension[format]}"`)
        .send(body);
    },
  );

  app.post(
    '/projects/:project/comparisons/:id/evaluate',
    {
      config: { role: 'editor' },
      schema: {
        tags: ['Comparisons'],
        summary: 'Evaluate again with the current rules and exceptions',
        params: comparisonParams,
        response: { 200: comparisonSchema },
      },
    },
    async (request) => {
      const identity = identityOf(request);
      const project = await findProject(db, identity, request.params.project);
      const { row, report } = await reevaluate(services, identity, project, request.params.id);
      return { ...presentComparison(row, project.slug), report };
    },
  );

  app.get(
    '/rules',
    {
      config: { role: 'viewer' },
      schema: {
        tags: ['Catalogue'],
        summary: 'List classification rules',
        response: { 200: z.object({ items: z.array(ruleSchema) }) },
      },
    },
    async () => ({
      items: sortRules(api.registry.rules.rules).map((rule) => ({
        id: rule.id,
        summary: rule.summary,
        compatibility: rule.compatibility,
        severity: rule.severity,
        direction: rule.direction ?? null,
        formats: rule.formats ?? null,
        codes: rule.codes,
      })),
    }),
  );

  app.get(
    '/policies',
    {
      config: { role: 'viewer' },
      schema: {
        tags: ['Catalogue'],
        summary: 'List policies',
        response: {
          200: z.object({ items: z.array(z.object({ name: z.string(), description: z.string() })) }),
        },
      },
    },
    async () => ({
      items: api.registry.policies.map(({ name, description = '' }) => ({ name, description })),
    }),
  );
}
