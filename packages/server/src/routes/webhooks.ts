import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { type App, audit, type Identity, identityOf, type Services } from '../context.js';
import { deliveries, webhooks } from '../db/schema.js';
import { notFound } from '../errors.js';
import { newId, newSecret } from '../ids.js';
import { createWebhookSchema, deliverySchema, updateWebhookSchema, webhookSchema } from '../schemas.js';

const params = z.object({ id: z.uuid() });

const present = (row: typeof webhooks.$inferSelect) => ({
  id: row.id,
  name: row.name,
  type: row.type,
  url: row.url,
  events: row.events,
  active: row.active,
  createdAt: row.createdAt.toISOString(),
});

export function webhookRoutes(app: App, services: Services): void {
  const { db } = services;

  const find = async (identity: Identity, id: string) => {
    const [row] = await db
      .select()
      .from(webhooks)
      .where(and(eq(webhooks.id, id), eq(webhooks.teamId, identity.teamId)));
    if (!row) throw notFound('The webhook');
    return row;
  };

  app.get(
    '/webhooks',
    {
      config: { role: 'admin' },
      schema: {
        tags: ['Webhooks'],
        summary: 'List webhooks',
        response: { 200: z.object({ items: z.array(webhookSchema) }) },
      },
    },
    async (request) => {
      const rows = await db
        .select()
        .from(webhooks)
        .where(eq(webhooks.teamId, identityOf(request).teamId))
        .orderBy(webhooks.id);
      return { items: rows.map(present) };
    },
  );

  app.post(
    '/webhooks',
    {
      config: { role: 'admin' },
      schema: {
        tags: ['Webhooks'],
        summary: 'Create a webhook',
        description:
          'The signing secret is part of this response only. Receivers verify `X-APICompare-Signature-256`, the ' +
          'HMAC-SHA256 of the timestamp header, a dot and the body.',
        body: createWebhookSchema,
        response: { 201: webhookSchema.extend({ secret: z.string() }).meta({ id: 'CreatedWebhook' }) },
      },
    },
    async (request, reply) => {
      const identity = identityOf(request);
      const [row] = await db
        .insert(webhooks)
        .values({ id: newId(), teamId: identity.teamId, secret: newSecret(), ...request.body })
        .returning();
      await audit(db, identity, 'webhook.created', row!.name, { events: row!.events });
      return reply.status(201).send({ ...present(row!), secret: row!.secret });
    },
  );

  app.patch(
    '/webhooks/:id',
    {
      config: { role: 'admin' },
      schema: {
        tags: ['Webhooks'],
        summary: 'Change a webhook',
        params,
        body: updateWebhookSchema,
        response: { 200: webhookSchema },
      },
    },
    async (request) => {
      const identity = identityOf(request);
      const row = await find(identity, request.params.id);
      const changes = Object.fromEntries(Object.entries(request.body).filter(([, v]) => v !== undefined));
      if (Object.keys(changes).length === 0) return present(row);
      const [updated] = await db.update(webhooks).set(changes).where(eq(webhooks.id, row.id)).returning();
      await audit(db, identity, 'webhook.updated', row.name, { fields: Object.keys(changes) });
      return present(updated!);
    },
  );

  app.delete(
    '/webhooks/:id',
    {
      config: { role: 'admin' },
      schema: { tags: ['Webhooks'], summary: 'Delete a webhook', params, response: { 204: z.null() } },
    },
    async (request, reply) => {
      const identity = identityOf(request);
      const row = await find(identity, request.params.id);
      await db.delete(webhooks).where(eq(webhooks.id, row.id));
      await audit(db, identity, 'webhook.deleted', row.name);
      return reply.status(204).send(null);
    },
  );

  app.post(
    '/webhooks/:id/test',
    {
      config: { role: 'admin' },
      schema: {
        tags: ['Webhooks'],
        summary: 'Send a test event',
        params,
        response: { 202: z.object({ delivery: z.uuid() }) },
      },
    },
    async (request, reply) => {
      const identity = identityOf(request);
      const row = await find(identity, request.params.id);
      const delivery = await services.webhooks.enqueue(row.id, {
        event: 'ping',
        team: identity.team.slug,
        message: `Test event from APICompare, sent by ${identity.name}.`,
        data: {},
      });
      void services.webhooks.flush();
      return reply.status(202).send({ delivery });
    },
  );

  app.get(
    '/webhooks/:id/deliveries',
    {
      config: { role: 'admin' },
      schema: {
        tags: ['Webhooks'],
        summary: 'List the latest deliveries',
        params,
        response: { 200: z.object({ items: z.array(deliverySchema) }) },
      },
    },
    async (request) => {
      const row = await find(identityOf(request), request.params.id);
      const rows = await db
        .select()
        .from(deliveries)
        .where(eq(deliveries.webhookId, row.id))
        .orderBy(desc(deliveries.id))
        .limit(50);
      return {
        items: rows.map((d) => ({
          id: d.id,
          event: d.event,
          status: d.status,
          attempts: d.attempts,
          responseStatus: d.responseStatus,
          error: d.error,
          createdAt: d.createdAt.toISOString(),
        })),
      };
    },
  );
}
