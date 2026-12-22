import { and, eq, gt, isNull, lt, or, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { Identity } from './context.js';
import type { Database } from './db/index.js';
import { type Role, sessions, teams, tokens } from './db/schema.js';
import { hashToken, newId, newSecret, newToken } from './ids.js';

export const SESSION_COOKIE = 'apicompare_session';
export const SESSION_DAYS = 7;

const notExpired = or(isNull(tokens.expiresAt), gt(tokens.expiresAt, sql`now()`));

const identityColumns = {
  tokenId: tokens.id,
  name: tokens.name,
  role: tokens.role,
  teamId: tokens.teamId,
  team: { slug: teams.slug, name: teams.name },
};

export async function authenticateToken(db: Database, token: string): Promise<Identity | null> {
  const [found] = await db
    .select(identityColumns)
    .from(tokens)
    .innerJoin(teams, eq(teams.id, tokens.teamId))
    .where(and(eq(tokens.hash, hashToken(token)), notExpired));
  if (!found) return null;
  // Once per minute is precise enough and spares a write per request.
  await db
    .update(tokens)
    .set({ lastUsedAt: sql`now()` })
    .where(
      and(
        eq(tokens.id, found.tokenId),
        or(isNull(tokens.lastUsedAt), lt(tokens.lastUsedAt, sql`now() - interval '1 minute'`)),
      ),
    );
  return found;
}

/** A session is bound to its token: revoking the token ends it. */
async function authenticateSession(db: Database, value: string): Promise<Identity | null> {
  const [found] = await db
    .select(identityColumns)
    .from(sessions)
    .innerJoin(tokens, eq(tokens.id, sessions.tokenId))
    .innerJoin(teams, eq(teams.id, tokens.teamId))
    .where(and(eq(sessions.hash, hashToken(value)), gt(sessions.expiresAt, sql`now()`), notExpired));
  return found ?? null;
}

export async function authenticate(
  db: Database,
  request: FastifyRequest,
): Promise<{ identity: Identity | null; viaCookie: boolean }> {
  const header = request.headers.authorization;
  if (header !== undefined) {
    const token = /^Bearer (\S+)$/i.exec(header)?.[1];
    return { identity: token ? await authenticateToken(db, token) : null, viaCookie: false };
  }
  const cookie = request.cookies[SESSION_COOKIE];
  return { identity: cookie ? await authenticateSession(db, cookie) : null, viaCookie: cookie !== undefined };
}

export async function createSession(db: Database, tokenId: string): Promise<string> {
  const value = newSecret();
  await db.delete(sessions).where(lt(sessions.expiresAt, sql`now()`));
  await db.insert(sessions).values({
    hash: hashToken(value),
    tokenId,
    expiresAt: new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000),
  });
  return value;
}

export async function endSession(db: Database, value: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.hash, hashToken(value)));
}

export async function createToken(
  db: Database,
  input: { teamId: string; name: string; role: Role; expiresAt?: Date | undefined },
  token = newToken(),
): Promise<{ token: string; row: typeof tokens.$inferSelect }> {
  const [row] = await db
    .insert(tokens)
    .values({
      id: newId(),
      teamId: input.teamId,
      name: input.name,
      role: input.role,
      hash: hashToken(token),
      prefix: token.slice(0, 10),
      expiresAt: input.expiresAt ?? null,
    })
    .returning();
  return { token, row: row! };
}

export async function createTeam(db: Database, name: string): Promise<typeof teams.$inferSelect> {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
  const [team] = await db
    .insert(teams)
    .values({ id: newId(), slug: slug || 'team', name })
    .returning();
  return team!;
}
