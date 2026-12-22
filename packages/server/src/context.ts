import type { IncomingMessage, ServerResponse } from 'node:http';
import type { VerdictSettings } from '@apicompare/sdk';
import { type ApiCompare, mergeSettings } from '@apicompare/sdk';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest, RawServerDefault } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { ServerConfig } from './config.js';
import type { Database } from './db/index.js';
import { annotations, auditEvents, ignoreRules, projects, ROLES, type Role, teams } from './db/schema.js';
import { HttpError, notFound } from './errors.js';
import type { Evaluator } from './evaluator.js';
import { newId } from './ids.js';
import type { WebhookDispatcher } from './webhooks.js';

/** Dependencies of the route modules. */
export interface Services {
  config: ServerConfig;
  db: Database;
  evaluator: Evaluator;
  webhooks: WebhookDispatcher;
  /** Used for metadata only: rules, policies and rendering. */
  api: ApiCompare;
}

export type App = FastifyInstance<
  RawServerDefault,
  IncomingMessage,
  ServerResponse,
  FastifyBaseLogger,
  ZodTypeProvider
>;

export interface Identity {
  tokenId: string;
  name: string;
  role: Role;
  teamId: string;
  team: { slug: string; name: string };
}

declare module 'fastify' {
  interface FastifyRequest {
    identity: Identity | null;
  }
  interface FastifyContextConfig {
    /** Lowest role that may call the route. Every route has to state it, or `public`. */
    role?: Role | 'public';
  }
}

export function identityOf(request: FastifyRequest): Identity {
  if (!request.identity) throw new HttpError(401, 'unauthenticated', 'Authentication is required.');
  return request.identity;
}

export const hasRole = (actual: Role, required: Role): boolean =>
  ROLES.indexOf(actual) >= ROLES.indexOf(required);

export type Project = typeof projects.$inferSelect;

/** Looks up a project of the caller's team. Projects of other teams are reported as missing. */
export async function findProject(db: Database, identity: Identity, slug: string): Promise<Project> {
  const [project] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.teamId, identity.teamId), eq(projects.slug, slug)));
  if (!project) throw notFound(`Project "${slug}"`);
  return project;
}

/** Team settings, project settings, exceptions and annotations in the form the engine takes. */
export async function effectiveSettings(db: Database, project: Project): Promise<VerdictSettings> {
  const [[team], ignore, notes] = await Promise.all([
    db.select({ settings: teams.settings }).from(teams).where(eq(teams.id, project.teamId)),
    db.select().from(ignoreRules).where(eq(ignoreRules.projectId, project.id)).orderBy(asc(ignoreRules.id)),
    db.select().from(annotations).where(eq(annotations.projectId, project.id)).orderBy(asc(annotations.id)),
  ]);
  return {
    ...mergeSettings(team?.settings ?? {}, project.settings),
    ignore: ignore.map(({ match, reason, expires, approvedBy, link }) => ({
      match,
      reason,
      approvedBy,
      ...(expires !== null && { expires }),
      ...(link !== null && { link }),
    })),
    annotations: notes.map(({ match, note, author, link }) => ({
      match,
      note,
      author,
      ...(link !== null && { link }),
    })),
  };
}

export async function audit(
  db: Database,
  identity: Identity,
  action: string,
  target: string,
  details: Record<string, unknown> = {},
): Promise<void> {
  await db
    .insert(auditEvents)
    .values({ id: newId(), teamId: identity.teamId, actor: identity.name, action, target, details });
}
