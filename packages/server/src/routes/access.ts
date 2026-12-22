import { and, count, desc, eq, lt } from 'drizzle-orm';
import { z } from 'zod';
import {
  authenticateToken,
  createSession,
  createToken,
  endSession,
  SESSION_COOKIE,
  SESSION_DAYS,
} from '../access.js';
import { type App, audit, identityOf, type Services } from '../context.js';
import { auditEvents, teams, tokens } from '../db/schema.js';
import { conflict, HttpError, invalid, notFound } from '../errors.js';
import {
  auditSchema,
  createTokenSchema,
  meSchema,
  page,
  pageQuery,
  teamSchema,
  tokenSchema,
  updateTeamSchema,
} from '../schemas.js';

const presentToken = (row: typeof tokens.$inferSelect) => ({
  id: row.id,
  name: row.name,
  role: row.role,
  prefix: row.prefix,
  expiresAt: row.expiresAt?.toISOString() ?? null,
  lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
});

export function accessRoutes(app: App, services: Services): void {
  const { db, config } = services;
  const cookie = {
    path: '/',
    httpOnly: true,
    sameSite: 'strict',
    secure: config.publicUrl?.startsWith('https:') ?? false,
  } as const;

  app.post(
    '/session',
    {
      config: { role: 'public', rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['Access'],
        summary: 'Sign in',
        description: 'Exchanges a token for a session cookie. Programs should send the token itself instead.',
        body: z.strictObject({ token: z.string().max(200) }),
        response: { 200: meSchema },
      },
    },
    async (request, reply) => {
      const identity = await authenticateToken(db, request.body.token.trim());
      if (!identity) throw new HttpError(401, 'unauthenticated', 'The token is unknown or has expired.');
      reply.setCookie(SESSION_COOKIE, await createSession(db, identity.tokenId), {
        ...cookie,
        maxAge: SESSION_DAYS * 24 * 60 * 60,
      });
      return { name: identity.name, role: identity.role, team: identity.team };
    },
  );

  app.delete(
    '/session',
    {
      config: { role: 'public' },
      schema: { tags: ['Access'], summary: 'Sign out', response: { 204: z.null() } },
    },
    async (request, reply) => {
      const value = request.cookies[SESSION_COOKIE];
      if (value) await endSession(db, value);
      return reply.clearCookie(SESSION_COOKIE, cookie).status(204).send(null);
    },
  );

  app.get(
    '/me',
    {
      config: { role: 'viewer' },
      schema: { tags: ['Access'], summary: 'The identity behind the request', response: { 200: meSchema } },
    },
    async (request) => {
      const { name, role, team } = identityOf(request);
      return { name, role, team };
    },
  );

  const loadTeam = async (teamId: string) => {
    const [team] = await db.select().from(teams).where(eq(teams.id, teamId));
    return { slug: team!.slug, name: team!.name, settings: team!.settings };
  };

  app.get(
    '/team',
    {
      config: { role: 'viewer' },
      schema: { tags: ['Team'], summary: 'Team and its default settings', response: { 200: teamSchema } },
    },
    (request) => loadTeam(identityOf(request).teamId),
  );

  app.patch(
    '/team',
    {
      config: { role: 'admin' },
      schema: {
        tags: ['Team'],
        summary: 'Change the team',
        body: updateTeamSchema,
        response: { 200: teamSchema },
      },
    },
    async (request) => {
      const identity = identityOf(request);
      const { name, settings } = request.body;
      if (settings?.policy !== undefined) assertPolicy(services, settings.policy);
      if (name !== undefined || settings !== undefined) {
        await db
          .update(teams)
          .set({ ...(name !== undefined && { name }), ...(settings !== undefined && { settings }) })
          .where(eq(teams.id, identity.teamId));
        await audit(db, identity, 'team.updated', identity.team.slug, { ...request.body });
      }
      return loadTeam(identity.teamId);
    },
  );

  app.get(
    '/tokens',
    {
      config: { role: 'admin' },
      schema: {
        tags: ['Team'],
        summary: 'List access tokens',
        response: { 200: z.object({ items: z.array(tokenSchema) }) },
      },
    },
    async (request) => {
      const rows = await db
        .select()
        .from(tokens)
        .where(eq(tokens.teamId, identityOf(request).teamId))
        .orderBy(tokens.id);
      return { items: rows.map(presentToken) };
    },
  );

  app.post(
    '/tokens',
    {
      config: { role: 'admin' },
      schema: {
        tags: ['Team'],
        summary: 'Create an access token',
        description: 'The token is part of this response only. It cannot be retrieved later.',
        body: createTokenSchema,
        response: { 201: tokenSchema.extend({ token: z.string() }).meta({ id: 'CreatedToken' }) },
      },
    },
    async (request, reply) => {
      const identity = identityOf(request);
      const { name, role } = request.body;
      const expiresAt = request.body.expiresAt === undefined ? undefined : new Date(request.body.expiresAt);
      if (expiresAt && expiresAt.getTime() <= Date.now()) throw invalid('"expiresAt" lies in the past.');
      const { token, row } = await createToken(db, { teamId: identity.teamId, name, role, expiresAt });
      await audit(db, identity, 'token.created', name, { role });
      return reply.status(201).send({ ...presentToken(row), token });
    },
  );

  app.delete(
    '/tokens/:id',
    {
      config: { role: 'admin' },
      schema: {
        tags: ['Team'],
        summary: 'Revoke an access token',
        params: z.object({ id: z.uuid() }),
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      const identity = identityOf(request);
      const own = and(eq(tokens.id, request.params.id), eq(tokens.teamId, identity.teamId));
      const [row] = await db.select().from(tokens).where(own);
      if (!row) throw notFound('The token');
      if (row.role === 'admin') {
        const [admins] = await db
          .select({ value: count() })
          .from(tokens)
          .where(and(eq(tokens.teamId, identity.teamId), eq(tokens.role, 'admin')));
        if (admins!.value <= 1) throw conflict('This is the last administrator token of the team.');
      }
      await db.delete(tokens).where(own);
      await audit(db, identity, 'token.revoked', row.name, { role: row.role });
      return reply.status(204).send(null);
    },
  );

  app.get(
    '/audit',
    {
      config: { role: 'admin' },
      schema: {
        tags: ['Team'],
        summary: 'List administrative events, newest first',
        querystring: pageQuery,
        response: { 200: page(auditSchema) },
      },
    },
    async (request) => {
      const { limit, before } = request.query;
      const rows = await db
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.teamId, identityOf(request).teamId),
            before === undefined ? undefined : lt(auditEvents.id, before),
          ),
        )
        .orderBy(desc(auditEvents.id))
        .limit(limit + 1);
      return paginate(rows, limit, ({ teamId: _, createdAt, ...row }) => ({
        ...row,
        createdAt: createdAt.toISOString(),
      }));
    },
  );
}

/** Expects one row more than the limit, which tells whether there is another page. */
export function paginate<T extends { id: string }, R>(rows: T[], limit: number, present: (row: T) => R) {
  const items = rows.slice(0, limit);
  return { items: items.map(present), next: rows.length > limit ? items.at(-1)!.id : null };
}

export function assertPolicy({ api }: Services, name: string): void {
  const known = api.registry.policies.map((p) => p.name);
  if (!known.includes(name)) throw invalid(`Unknown policy "${name}". Available: ${known.join(', ')}.`);
}
