import { availableParallelism } from 'node:os';
import { z } from 'zod';

const flag = z.enum(['true', 'false', '1', '0', '']).transform((value) => value === 'true' || value === '1');

const environment = z.object({
  DATABASE_URL: z.string().min(1),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  /** Address under which people reach the server. Used in links and to decide on secure cookies. */
  PUBLIC_URL: z.url({ protocol: /^https?$/ }).optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  TRUST_PROXY: flag.default(false),
  MAX_BODY_MB: z.coerce.number().min(1).max(512).default(32),
  WORKERS: z.coerce.number().int().min(1).max(64).optional(),
  COMPARISON_TIMEOUT_SECONDS: z.coerce.number().min(1).max(600).default(60),
  ALLOW_PRIVATE_WEBHOOKS: flag.default(false),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(600),
  /** Creates a team with this admin token when the database is empty. */
  BOOTSTRAP_TOKEN: z
    .string()
    .regex(/^apc_[\w-]{32,}$/, 'must be "apc_" followed by at least 32 letters, digits, "-" or "_"')
    .optional()
    .or(z.literal('').transform(() => undefined)),
  BOOTSTRAP_TEAM: z.string().trim().min(1).max(100).default('Default'),
});

export interface ServerConfig {
  databaseUrl: string;
  host: string;
  port: number;
  publicUrl: string | undefined;
  logLevel: string;
  trustProxy: boolean;
  bodyLimit: number;
  workers: number;
  comparisonTimeout: number;
  allowPrivateWebhooks: boolean;
  rateLimit: number;
  bootstrapToken: string | undefined;
  bootstrapTeam: string;
}

/** Reads the configuration from the environment and reports every problem at once. */
export function readConfig(env: Record<string, string | undefined>): ServerConfig {
  const result = environment.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  ${issue.path.join('.')}: ${issue.message}`);
    throw new Error(`Invalid environment:\n${problems.join('\n')}`);
  }
  const e = result.data;
  return {
    databaseUrl: e.DATABASE_URL,
    host: e.HOST,
    port: e.PORT,
    publicUrl: e.PUBLIC_URL?.replace(/\/+$/, ''),
    logLevel: e.LOG_LEVEL,
    trustProxy: e.TRUST_PROXY,
    bodyLimit: e.MAX_BODY_MB * 1024 * 1024,
    workers: e.WORKERS ?? Math.max(1, availableParallelism() - 1),
    comparisonTimeout: e.COMPARISON_TIMEOUT_SECONDS * 1000,
    allowPrivateWebhooks: e.ALLOW_PRIVATE_WEBHOOKS,
    rateLimit: e.RATE_LIMIT_PER_MINUTE,
    bootstrapToken: e.BOOTSTRAP_TOKEN,
    bootstrapTeam: e.BOOTSTRAP_TEAM,
  };
}
