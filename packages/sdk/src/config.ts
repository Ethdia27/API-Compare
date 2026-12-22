import {
  CATEGORIES,
  type ChangeMatcher,
  COMPATIBILITIES,
  globMatch,
  type PolicyRule,
  type RiskOverrides,
  SEVERITIES,
  type Thresholds,
} from '@apicompare/core';
import { z } from 'zod';

const compatibility = z.enum(COMPATIBILITIES);
const severity = z.enum(SEVERITIES);
const name = z.string().min(1).max(200);

const oneOrMany = <T extends z.ZodType>(schema: T) => z.union([schema, z.array(schema).min(1)]);

const matcherShape = z
  .strictObject({
    id: oneOrMany(name),
    rule: oneOrMany(name),
    code: oneOrMany(name),
    operation: oneOrMany(name),
    type: oneOrMany(name),
    path: oneOrMany(name),
    category: oneOrMany(z.enum(CATEGORIES)),
    compatibility: oneOrMany(compatibility),
    severity: oneOrMany(severity),
    direction: oneOrMany(z.enum(['input', 'output'])),
  } satisfies Record<keyof ChangeMatcher, z.ZodType>)
  .partial()
  .refine((matcher) => Object.values(matcher).some((v) => v !== undefined), {
    message: 'At least one condition is required. An empty matcher would select every change.',
  });

/** Selects changes. The engine's type uses read-only lists, which Zod can only express by freezing them. */
export const matcherSchema = matcherShape.meta({ id: 'ChangeMatcher' }) as unknown as z.ZodType<
  ChangeMatcher,
  ChangeMatcher
>;

const classificationSchema = z
  .strictObject({ compatibility: compatibility.exactOptional(), severity: severity.exactOptional() })
  .refine((c) => c.compatibility !== undefined || c.severity !== undefined, {
    message: 'Set "compatibility", "severity" or both.',
  });

export const ruleOverridesSchema = z.record(
  name,
  z.union([compatibility, z.literal('off'), classificationSchema]),
);

export const customRuleSchema = z
  .strictObject({
    id: name,
    match: matcherSchema,
    set: classificationSchema,
    reason: z.string().min(1).max(2000),
  })
  .meta({ id: 'CustomRule' });

const dateSchema = z
  .string()
  .refine((text) => /^\d{4}-\d{2}-\d{2}(T.*)?$/.test(text) && !Number.isNaN(Date.parse(text)), {
    message: 'Expected a date such as 2026-12-31.',
  });

export const ignoreRuleSchema = z.strictObject({
  match: matcherSchema,
  /** Mandatory, so that nobody has to guess later why a breaking change was accepted. */
  reason: z.string().min(1).max(2000),
  expires: dateSchema.optional(),
  approvedBy: name.optional(),
  link: z.url({ protocol: /^https?$/ }).optional(),
});

export const annotationSchema = z.strictObject({
  match: matcherSchema,
  note: z.string().min(1).max(2000),
  author: name.optional(),
  link: z.url({ protocol: /^https?$/ }).optional(),
});

const count = z.number().int().min(0);

/** `null` lifts a limit, including the default of no breaking changes. */
export const thresholdsSchema = z
  .strictObject({
    maxBreaking: count.nullable(),
    maxRisky: count.nullable(),
    maxBehavioural: count.nullable(),
    maxRiskScore: z.number().min(0).max(100).nullable(),
    failOnSeverity: severity.nullable(),
  })
  .partial();

const points = z.number().min(-100).max(100);

export const riskSchema = z
  .strictObject({
    base: z.partialRecord(compatibility, z.partialRecord(severity, points)),
    points: z.record(name, points),
    factors: z.array(
      z.strictObject({
        id: name,
        points,
        reason: z.string().min(1).max(500),
        match: matcherSchema,
        details: z.record(name, z.union([z.string(), z.number(), z.boolean()])).optional(),
      }),
    ),
    blastRadius: z.strictObject({ perDoubling: points, max: points }).partial(),
    decay: z.number().min(0).max(0.99),
    levels: z.strictObject({ medium: points, high: points, critical: points }).partial(),
  })
  .partial()
  .meta({ id: 'RiskSettings' });

const reference = z.string().min(1).max(1000);

export const dependencySchema = z.strictObject({
  service: name,
  /** Operations the consumer uses, globs allowed. Any operation by default. */
  operations: z.array(name).min(1).optional(),
});

/** Settings that decide the verdict, without exceptions for individual changes. */
export const policySettingsShape = {
  policy: name.optional(),
  rules: ruleOverridesSchema.optional(),
  customRules: z.array(customRuleSchema).optional(),
  thresholds: thresholdsSchema.optional(),
  risk: riskSchema.optional(),
  /** Reports changes of descriptions and summaries too. */
  includeDocumentation: z.boolean().optional(),
  /** Fails when a specification contains errors, instead of comparing what could be understood. */
  strict: z.boolean().optional(),
};

/** They can be given for the whole workspace and per service. */
const verdictShape = {
  ...policySettingsShape,
  ignore: z.array(ignoreRuleSchema).optional(),
  annotations: z.array(annotationSchema).optional(),
};

export const serviceSchema = z.strictObject({
  /** With a wildcard in `spec`, the `*` in the name stands for whatever the wildcard matched. */
  name,
  /** Path of the current specification, relative to the configuration file. `*` matches within one directory. */
  spec: reference,
  format: name.optional(),
  /**
   * What to compare with: a file or URL, `git:<ref>`, `git:<ref>:<path>`, or `stored:<label>`. Defaults to
   * `stored`, the baseline in the version store.
   */
  baseline: reference.optional(),
  /** Services this one calls. A plain name stands for any operation of that service. */
  dependsOn: z.array(z.union([name.transform((service) => ({ service })), dependencySchema])).optional(),
  importRoots: z.array(reference).optional(),
  /** Project on the server. Derived from the name by default. */
  project: name.optional(),
  ...verdictShape,
});

export const configSchema = z
  .strictObject({
    $schema: z.string().optional(),
    version: z.literal(1),
    /** Modules that export an APICompare plugin, resolved relative to the configuration file. */
    plugins: z.array(reference).optional(),
    /** Directory of stored versions. */
    store: reference.optional(),
    /** Allows references to `http(s)` URLs inside specifications. Off by default. */
    allowRemoteReferences: z.boolean().optional(),
    /** Address of an APICompare server, used by `apicompare push`. */
    server: z.url({ protocol: /^https?$/ }).optional(),
    services: z.array(serviceSchema).optional(),
    ...verdictShape,
  })
  .superRefine((config, context) => {
    const names = new Set<string>();
    config.services?.forEach((service, index) => {
      if (names.has(service.name)) {
        context.addIssue({
          code: 'custom',
          path: ['services', index, 'name'],
          message: `The service "${service.name}" is defined more than once.`,
        });
      }
      names.add(service.name);
      if (service.spec.includes('*') !== service.name.includes('*')) {
        context.addIssue({
          code: 'custom',
          path: ['services', index, 'name'],
          message: 'Use a wildcard in both "name" and "spec", or in neither.',
        });
      }
    });
    config.services?.forEach((service, index) => {
      service.dependsOn?.forEach((dependency, position) => {
        // Services found through a wildcard are only known once the files have been listed.
        if ([...names].some((pattern) => globMatch(pattern, dependency.service))) return;
        context.addIssue({
          code: 'custom',
          path: ['services', index, 'dependsOn', position],
          message: `Unknown service "${dependency.service}".`,
        });
      });
    });
  });

export type Config = z.output<typeof configSchema>;
/** The configuration as written, before defaults and shorthands are resolved. */
export type ConfigInput = z.input<typeof configSchema>;
export type ServiceConfig = z.output<typeof serviceSchema>;

/** The part of the configuration that decides a verdict. */
export interface VerdictSettings {
  policy?: string | undefined;
  rules?: z.output<typeof ruleOverridesSchema> | undefined;
  customRules?: PolicyRule[] | undefined;
  ignore?: z.output<typeof ignoreRuleSchema>[] | undefined;
  annotations?: z.output<typeof annotationSchema>[] | undefined;
  thresholds?: Thresholds | undefined;
  risk?: RiskOverrides | undefined;
  includeDocumentation?: boolean | undefined;
  strict?: boolean | undefined;
}

/** The configuration is invalid. The message lists every problem with its position. */
export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

export function parseConfig(input: unknown, origin = 'configuration'): Config {
  const result = configSchema.safeParse(input);
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => {
    const path = issue.path.map((p) => (typeof p === 'number' ? `[${p}]` : `.${String(p)}`)).join('');
    return `  ${path.replace(/^\./, '') || '(root)'}: ${issue.message}`;
  });
  throw new ConfigError(`Invalid ${origin}:\n${problems.join('\n')}`);
}

/** Typed helper for JavaScript configuration files. */
export function defineConfig(config: ConfigInput): ConfigInput {
  return config;
}

/** JSON Schema of the configuration file, for completion and validation in editors. */
export function configJsonSchema(): unknown {
  return z.toJSONSchema(configSchema, { io: 'input', unrepresentable: 'any' });
}

/** Service settings extend the workspace settings: lists are joined, objects merged, scalars replaced. */
export function mergeSettings(base: VerdictSettings, override: VerdictSettings): VerdictSettings {
  const concat = <T>(a: T[] | undefined, b: T[] | undefined): T[] => [...(a ?? []), ...(b ?? [])];
  return {
    policy: override.policy ?? base.policy,
    rules: { ...base.rules, ...override.rules },
    customRules: concat(base.customRules, override.customRules),
    ignore: concat(base.ignore, override.ignore),
    annotations: concat(base.annotations, override.annotations),
    thresholds:
      base.thresholds || override.thresholds ? { ...base.thresholds, ...override.thresholds } : undefined,
    risk: mergeRisk(base.risk, override.risk),
    includeDocumentation: override.includeDocumentation ?? base.includeDocumentation,
    strict: override.strict ?? base.strict,
  };
}

function mergeRisk(a: RiskOverrides = {}, b: RiskOverrides = {}): RiskOverrides {
  const base: NonNullable<RiskOverrides['base']> = { ...a.base };
  for (const key of COMPATIBILITIES) if (b.base?.[key]) base[key] = { ...base[key], ...b.base[key] };
  const decay = b.decay ?? a.decay;
  return {
    base,
    factors: [
      ...(a.factors ?? []).filter((f) => !b.factors?.some((g) => g.id === f.id)),
      ...(b.factors ?? []),
    ],
    points: { ...a.points, ...b.points },
    blastRadius: { ...a.blastRadius, ...b.blastRadius },
    levels: { ...a.levels, ...b.levels },
    ...(decay !== undefined && { decay }),
  };
}
