import { bundleSchema, digestOf } from '@apicompare/sdk';
import { and, asc, desc, eq, lt } from 'drizzle-orm';
import { z } from 'zod';
import { addVersion, findVersion, presentComparison, presentProjects, setBaseline } from '../comparisons.js';
import { type App, audit, findProject, identityOf, type Project, type Services } from '../context.js';
import { annotations, ignoreRules, projects, versions } from '../db/schema.js';
import { conflict, invalid, notFound } from '../errors.js';
import { newId } from '../ids.js';
import {
  annotationInput,
  annotationOutput,
  comparisonSummarySchema,
  createProjectSchema,
  createVersionSchema,
  ignoreRuleInput,
  ignoreRuleOutput,
  page,
  pageQuery,
  projectSchema,
  updateProjectSchema,
  versionSchema,
} from '../schemas.js';
import { assertPolicy, paginate } from './access.js';

const projectParams = z.object({ project: z.string() });
const versionParams = projectParams.extend({ label: z.string() });
const entryParams = projectParams.extend({ id: z.uuid() });

const versionColumns = {
  id: versions.id,
  label: versions.label,
  title: versions.title,
  apiVersion: versions.apiVersion,
  format: versions.format,
  formatVersion: versions.formatVersion,
  operations: versions.operations,
  types: versions.types,
  problems: versions.problems,
  digest: versions.digest,
  origin: versions.origin,
  createdBy: versions.createdBy,
  createdAt: versions.createdAt,
};

type VersionRow = Pick<typeof versions.$inferSelect, keyof typeof versionColumns>;

const presentVersion = (row: VersionRow, baselineId: string | null) => ({
  label: row.label,
  title: row.title,
  apiVersion: row.apiVersion,
  format: row.format,
  formatVersion: row.formatVersion,
  operations: row.operations,
  types: row.types,
  problems: row.problems,
  digest: row.digest,
  baseline: row.id === baselineId,
  origin: row.origin,
  createdBy: row.createdBy,
  createdAt: row.createdAt.toISOString(),
});

export function projectRoutes(app: App, services: Services): void {
  const { db } = services;

  const present = async (project: Project) => (await presentProjects(services, [project]))[0]!;

  /** Names of other projects are references, so a typo should not go unnoticed. */
  const assertDependencies = async (
    teamId: string,
    own: string,
    dependsOn: { service: string }[] | undefined,
  ): Promise<void> => {
    if (!dependsOn?.length) return;
    const known = await db.select({ slug: projects.slug }).from(projects).where(eq(projects.teamId, teamId));
    for (const { service } of dependsOn) {
      if (service === own) throw invalid('A project cannot depend on itself.');
      if (!known.some((p) => p.slug === service))
        throw invalid(`Unknown project "${service}" in "dependsOn".`);
    }
  };

  app.get(
    '/projects',
    {
      config: { role: 'viewer' },
      schema: {
        tags: ['Projects'],
        summary: 'List projects',
        response: { 200: z.object({ items: z.array(projectSchema) }) },
      },
    },
    async (request) => {
      const rows = await db
        .select()
        .from(projects)
        .where(eq(projects.teamId, identityOf(request).teamId))
        .orderBy(asc(projects.name));
      return { items: await presentProjects(services, rows) };
    },
  );

  app.post(
    '/projects',
    {
      config: { role: 'editor' },
      schema: {
        tags: ['Projects'],
        summary: 'Create a project',
        body: createProjectSchema,
        response: { 201: projectSchema },
      },
    },
    async (request, reply) => {
      const identity = identityOf(request);
      const { slug, name, description = '', settings = {}, dependsOn = [] } = request.body;
      if (settings.policy !== undefined) assertPolicy(services, settings.policy);
      await assertDependencies(identity.teamId, slug, dependsOn);
      const [project] = await db
        .insert(projects)
        .values({ id: newId(), teamId: identity.teamId, slug, name, description, settings, dependsOn })
        .onConflictDoNothing()
        .returning();
      if (!project) throw conflict(`A project "${slug}" exists already.`);
      await audit(db, identity, 'project.created', slug);
      return reply.status(201).send(await present(project));
    },
  );

  app.get(
    '/projects/:project',
    {
      config: { role: 'viewer' },
      schema: {
        tags: ['Projects'],
        summary: 'Get a project',
        params: projectParams,
        response: { 200: projectSchema },
      },
    },
    async (request) => present(await findProject(db, identityOf(request), request.params.project)),
  );

  app.patch(
    '/projects/:project',
    {
      config: { role: 'editor' },
      schema: {
        tags: ['Projects'],
        summary: 'Change a project',
        params: projectParams,
        body: updateProjectSchema,
        response: { 200: projectSchema },
      },
    },
    async (request) => {
      const identity = identityOf(request);
      const project = await findProject(db, identity, request.params.project);
      const changes = Object.fromEntries(Object.entries(request.body).filter(([, v]) => v !== undefined));
      if (Object.keys(changes).length === 0) return present(project);
      if (request.body.settings?.policy !== undefined) assertPolicy(services, request.body.settings.policy);
      await assertDependencies(identity.teamId, project.slug, request.body.dependsOn);
      const [updated] = await db.update(projects).set(changes).where(eq(projects.id, project.id)).returning();
      await audit(db, identity, 'project.updated', project.slug, changes);
      return present(updated!);
    },
  );

  app.delete(
    '/projects/:project',
    {
      config: { role: 'admin' },
      schema: {
        tags: ['Projects'],
        summary: 'Delete a project with its versions, comparisons and rules',
        params: projectParams,
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      const identity = identityOf(request);
      const project = await findProject(db, identity, request.params.project);
      await db.delete(projects).where(eq(projects.id, project.id));
      await audit(db, identity, 'project.deleted', project.slug);
      return reply.status(204).send(null);
    },
  );

  // --- Versions ---------------------------------------------------------------------------------------------

  app.get(
    '/projects/:project/versions',
    {
      config: { role: 'viewer' },
      schema: {
        tags: ['Versions'],
        summary: 'List versions, newest first',
        params: projectParams,
        querystring: pageQuery,
        response: { 200: page(versionSchema) },
      },
    },
    async (request) => {
      const project = await findProject(db, identityOf(request), request.params.project);
      const { limit, before } = request.query;
      const rows = await db
        .select(versionColumns)
        .from(versions)
        .where(
          and(eq(versions.projectId, project.id), before === undefined ? undefined : lt(versions.id, before)),
        )
        .orderBy(desc(versions.id))
        .limit(limit + 1);
      return paginate(rows, limit, (row) => presentVersion(row, project.baselineId));
    },
  );

  app.post(
    '/projects/:project/versions',
    {
      config: { role: 'publisher' },
      schema: {
        tags: ['Versions'],
        summary: 'Upload a version',
        description:
          'Stores a released specification and compares it with the version before. Uploading the same content ' +
          'again has no effect. Files the specification refers to must be part of the request.',
        params: projectParams,
        body: createVersionSchema,
        response: {
          200: z.object({
            version: versionSchema,
            created: z.boolean(),
            comparison: comparisonSummarySchema.nullable(),
          }),
        },
      },
    },
    async (request) => {
      const identity = identityOf(request);
      const project = await findProject(db, identity, request.params.project);
      const { spec, label, baseline, origin } = request.body;
      const { version, created, comparison } = await addVersion(services, identity, project, {
        bundle: spec,
        digest: digestOf(spec),
        label,
        baseline,
        origin,
      });
      return {
        version: presentVersion(version, baseline ? version.id : project.baselineId),
        created,
        comparison: comparison ? presentComparison(comparison.row, project.slug) : null,
      };
    },
  );

  app.get(
    '/projects/:project/versions/:label',
    {
      config: { role: 'viewer' },
      schema: {
        tags: ['Versions'],
        summary: 'Get a version with its specification',
        params: versionParams,
        response: { 200: versionSchema.extend({ spec: bundleSchema }).meta({ id: 'VersionWithSpec' }) },
      },
    },
    async (request) => {
      const project = await findProject(db, identityOf(request), request.params.project);
      const version = await findVersion(services, project, request.params.label);
      return { ...presentVersion(version, project.baselineId), spec: version.bundle };
    },
  );

  app.delete(
    '/projects/:project/versions/:label',
    {
      config: { role: 'admin' },
      schema: {
        tags: ['Versions'],
        summary: 'Delete a version and the comparisons based on it',
        params: versionParams,
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      const identity = identityOf(request);
      const project = await findProject(db, identity, request.params.project);
      const version = await findVersion(services, project, request.params.label);
      if (version.id === project.baselineId) throw conflict('The baseline cannot be deleted.');
      await db.delete(versions).where(eq(versions.id, version.id));
      await audit(db, identity, 'version.deleted', `${project.slug}/${version.label}`);
      return reply.status(204).send(null);
    },
  );

  app.put(
    '/projects/:project/baseline',
    {
      config: { role: 'editor' },
      schema: {
        tags: ['Versions'],
        summary: 'Choose the version that candidates are compared with',
        params: projectParams,
        body: z.strictObject({ label: z.string() }),
        response: { 200: projectSchema },
      },
    },
    async (request) => {
      const identity = identityOf(request);
      const project = await findProject(db, identity, request.params.project);
      const version = await findVersion(services, project, request.body.label);
      if (version.id !== project.baselineId) await setBaseline(services, identity, project, version);
      return present({ ...project, baselineId: version.id });
    },
  );

  // --- Exceptions and notes ---------------------------------------------------------------------------------

  const presentIgnoreRule = (row: typeof ignoreRules.$inferSelect) => ({
    id: row.id,
    match: row.match,
    reason: row.reason,
    expires: row.expires,
    link: row.link,
    approvedBy: row.approvedBy,
    createdAt: row.createdAt.toISOString(),
  });

  app.get(
    '/projects/:project/ignore-rules',
    {
      config: { role: 'viewer' },
      schema: {
        tags: ['Exceptions'],
        summary: 'List accepted changes',
        params: projectParams,
        response: { 200: z.object({ items: z.array(ignoreRuleOutput) }) },
      },
    },
    async (request) => {
      const project = await findProject(db, identityOf(request), request.params.project);
      const rows = await db
        .select()
        .from(ignoreRules)
        .where(eq(ignoreRules.projectId, project.id))
        .orderBy(desc(ignoreRules.id));
      return { items: rows.map(presentIgnoreRule) };
    },
  );

  app.post(
    '/projects/:project/ignore-rules',
    {
      config: { role: 'editor' },
      schema: {
        tags: ['Exceptions'],
        summary: 'Accept changes',
        description:
          'Takes effect in new comparisons and in stored ones that are evaluated again. The approver is the caller.',
        params: projectParams,
        body: ignoreRuleInput,
        response: { 201: ignoreRuleOutput },
      },
    },
    async (request, reply) => {
      const identity = identityOf(request);
      const project = await findProject(db, identity, request.params.project);
      const { match, reason, expires = null, link = null } = request.body;
      const [row] = await db
        .insert(ignoreRules)
        .values({
          id: newId(),
          projectId: project.id,
          match,
          reason,
          expires,
          link,
          approvedBy: identity.name,
        })
        .returning();
      await audit(db, identity, 'ignore-rule.created', project.slug, { match, reason, expires });
      return reply.status(201).send(presentIgnoreRule(row!));
    },
  );

  app.delete(
    '/projects/:project/ignore-rules/:id',
    {
      config: { role: 'editor' },
      schema: {
        tags: ['Exceptions'],
        summary: 'Withdraw an exception',
        params: entryParams,
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      const identity = identityOf(request);
      const project = await findProject(db, identity, request.params.project);
      const [row] = await db
        .delete(ignoreRules)
        .where(and(eq(ignoreRules.id, request.params.id), eq(ignoreRules.projectId, project.id)))
        .returning();
      if (!row) throw notFound('The ignore rule');
      await audit(db, identity, 'ignore-rule.deleted', project.slug, {
        match: row.match,
        reason: row.reason,
      });
      return reply.status(204).send(null);
    },
  );

  const presentAnnotation = (row: typeof annotations.$inferSelect) => ({
    id: row.id,
    match: row.match,
    note: row.note,
    link: row.link,
    author: row.author,
    createdAt: row.createdAt.toISOString(),
  });

  app.get(
    '/projects/:project/annotations',
    {
      config: { role: 'viewer' },
      schema: {
        tags: ['Exceptions'],
        summary: 'List annotations',
        params: projectParams,
        response: { 200: z.object({ items: z.array(annotationOutput) }) },
      },
    },
    async (request) => {
      const project = await findProject(db, identityOf(request), request.params.project);
      const rows = await db
        .select()
        .from(annotations)
        .where(eq(annotations.projectId, project.id))
        .orderBy(desc(annotations.id));
      return { items: rows.map(presentAnnotation) };
    },
  );

  app.post(
    '/projects/:project/annotations',
    {
      config: { role: 'editor' },
      schema: {
        tags: ['Exceptions'],
        summary: 'Annotate changes without affecting the verdict',
        params: projectParams,
        body: annotationInput,
        response: { 201: annotationOutput },
      },
    },
    async (request, reply) => {
      const identity = identityOf(request);
      const project = await findProject(db, identity, request.params.project);
      const { match, note, link = null } = request.body;
      const [row] = await db
        .insert(annotations)
        .values({
          id: newId(),
          projectId: project.id,
          match,
          note,
          link,
          author: identity.name,
        })
        .returning();
      return reply.status(201).send(presentAnnotation(row!));
    },
  );

  app.delete(
    '/projects/:project/annotations/:id',
    {
      config: { role: 'editor' },
      schema: {
        tags: ['Exceptions'],
        summary: 'Delete an annotation',
        params: entryParams,
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      const project = await findProject(db, identityOf(request), request.params.project);
      const [row] = await db
        .delete(annotations)
        .where(and(eq(annotations.id, request.params.id), eq(annotations.projectId, project.id)))
        .returning();
      if (!row) throw notFound('The annotation');
      return reply.status(204).send(null);
    },
  );
}
