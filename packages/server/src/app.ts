import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ApiCompare, VERSION } from '@apicompare/sdk';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import serveStatic from '@fastify/static';
import swagger from '@fastify/swagger';
import { sql } from 'drizzle-orm';
import fastify, { type FastifyError } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  jsonSchemaTransformObject,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { authenticate } from './access.js';
import type { ServerConfig } from './config.js';
import { hasRole, type Services } from './context.js';
import type { Database } from './db/index.js';
import { HttpError } from './errors.js';
import type { Evaluator } from './evaluator.js';
import { accessRoutes } from './routes/access.js';
import { comparisonRoutes } from './routes/comparisons.js';
import { projectRoutes } from './routes/projects.js';
import { webhookRoutes } from './routes/webhooks.js';
import { errorSchema } from './schemas.js';
import { WebhookDispatcher } from './webhooks.js';

const DASHBOARD = fileURLToPath(new URL('../public', import.meta.url));

export interface AppOptions {
  config: ServerConfig;
  db: Database;
  evaluator: Evaluator;
  /** Directory of the compiled dashboard. Served when it exists. */
  dashboard?: string;
}

export async function createApp({ config, db, evaluator, dashboard = DASHBOARD }: AppOptions) {
  const app = fastify({
    bodyLimit: config.bodyLimit,
    trustProxy: config.trustProxy,
    logger: {
      level: config.logLevel,
      redact: ['req.headers.authorization', 'req.headers.cookie'],
    },
    forceCloseConnections: 'idle',
  }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  const webhooks = new WebhookDispatcher(db, { allowPrivate: config.allowPrivateWebhooks, log: app.log });
  const services: Services = { config, db, evaluator, webhooks, api: new ApiCompare() };
  app.addHook('onReady', async () => webhooks.start());
  app.addHook('onClose', async () => {
    await webhooks.stop();
    await evaluator.close();
  });

  app.setErrorHandler((error: FastifyError | HttpError, request, reply) => {
    const send = (status: number, code: string, message: string, details?: string[]) =>
      reply.status(status).send({ error: { code, message, ...(details?.length && { details }) } });
    if (error instanceof HttpError) return send(error.statusCode, error.code, error.message, error.details);
    if (hasZodFastifySchemaValidationErrors(error)) {
      const details = error.validation.map((v) => `${v.instancePath || '/'}: ${v.message}`);
      return send(400, 'invalid_request', 'The request does not match the schema.', details);
    }
    const status = error.statusCode ?? 500;
    if (status < 500) return send(status, status === 429 ? 'rate_limited' : 'bad_request', error.message);
    request.log.error({ err: error }, 'request failed');
    return send(500, 'internal', 'The request failed because of an internal error.');
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        styleSrc: ["'self'", "'unsafe-inline'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    // Meaningful only behind HTTPS, and harmful on a plain HTTP installation that moves later.
    strictTransportSecurity: config.publicUrl?.startsWith('https:') ?? false,
  });
  await app.register(cookie);
  await app.register(rateLimit, { max: config.rateLimit, timeWindow: '1 minute' });
  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'APICompare Server',
        version: VERSION,
        description: 'Stores API versions, compares them and keeps the history.',
        license: { name: 'MIT', identifier: 'MIT' },
      },
      servers: [{ url: '/' }],
      components: {
        securitySchemes: {
          token: { type: 'http', scheme: 'bearer', description: 'Access token starting with `apc_`.' },
          session: { type: 'apiKey', in: 'cookie', name: 'apicompare_session' },
        },
      },
      security: [{ token: [] }, { session: [] }],
    },
    transform: jsonSchemaTransform,
    transformObject: jsonSchemaTransformObject,
  });

  app.decorateRequest('identity', null);

  app.get('/healthz', { schema: { hide: true }, logLevel: 'warn' }, async () => ({
    status: 'ok',
    version: VERSION,
  }));
  app.get('/readyz', { schema: { hide: true }, logLevel: 'warn' }, async (_, reply) => {
    try {
      await db.execute(sql`select 1`);
      return { status: 'ok' };
    } catch {
      return reply.status(503).send({ status: 'unavailable' });
    }
  });
  app.get('/api/openapi.json', { schema: { hide: true } }, async () => app.swagger());

  await app.register(
    async (instance) => {
      const api = instance.withTypeProvider<ZodTypeProvider>();
      // Errors and access rules are the same everywhere, so routes state their role and nothing else.
      api.addHook('onRoute', (route) => {
        const role = route.config?.role;
        if (!role) throw new Error(`Route ${route.method} ${route.url} does not state who may use it.`);
        const errors = Object.fromEntries(
          [400, ...(role === 'public' ? [] : [401, 403]), 404, 409, 422, 429].map((s) => [s, errorSchema]),
        );
        route.schema = {
          ...route.schema,
          ...(role === 'public'
            ? { security: [] }
            : { description: `${route.schema?.description ?? ''}\n\nRequires the role \`${role}\`.`.trim() }),
          ...(route.schema?.response !== undefined && {
            response: { ...(route.schema.response as object), ...errors },
          }),
        };
      });
      api.addHook('onRequest', async (request) => {
        const required = request.routeOptions.config.role;
        if (required === 'public') return;
        const { identity, viaCookie } = await authenticate(db, request);
        if (!identity) throw new HttpError(401, 'unauthenticated', 'A valid access token is required.');
        // Browsers attach cookies to requests that other sites cause. `SameSite` covers most of them already.
        if (viaCookie && !['GET', 'HEAD'].includes(request.method)) {
          const site = request.headers['sec-fetch-site'];
          if (site !== undefined && site !== 'same-origin' && site !== 'none') {
            throw new HttpError(403, 'forbidden', 'Cross-site requests are not accepted.');
          }
        }
        if (required && !hasRole(identity.role, required)) {
          throw new HttpError(
            403,
            'forbidden',
            `This needs the role "${required}". Yours is "${identity.role}".`,
          );
        }
        request.identity = identity;
      });
      accessRoutes(api, services);
      projectRoutes(api, services);
      comparisonRoutes(api, services);
      webhookRoutes(api, services);
    },
    { prefix: '/api/v1' },
  );

  const hasDashboard = existsSync(dashboard);
  if (hasDashboard) {
    await app.register(serveStatic, {
      root: dashboard,
      // Asset names contain a hash of their content; the entry page refers to them and must stay fresh.
      setHeaders: (reply, file) =>
        void reply.header(
          'cache-control',
          file.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
        ),
    });
  }
  app.setNotFoundHandler((request, reply) => {
    const wantsPage = request.method === 'GET' && request.headers.accept?.includes('text/html');
    if (hasDashboard && wantsPage && !request.url.startsWith('/api/')) return reply.sendFile('index.html');
    return reply
      .status(404)
      .send({ error: { code: 'not_found', message: `${request.method} ${request.url} does not exist.` } });
  });
  return app;
}
