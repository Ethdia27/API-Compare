import type {
  Annotation,
  ChangeMatcher,
  Classification,
  ComparisonReport,
  Compatibility,
  DownstreamImpact,
  RiskLevel,
  Severity,
  Thresholds,
} from '@apicompare/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

export type Role = 'viewer' | 'publisher' | 'editor' | 'admin';

export interface Me {
  name: string;
  role: Role;
  team: { slug: string; name: string };
}

export interface CustomRule {
  id: string;
  match: ChangeMatcher;
  set: Partial<Classification>;
  reason: string;
}

export interface Settings {
  policy?: string;
  rules?: Record<string, Compatibility | 'off' | Partial<Classification>>;
  customRules?: CustomRule[];
  thresholds?: Thresholds;
  risk?: unknown;
  includeDocumentation?: boolean;
  strict?: boolean;
}

export interface Origin {
  commit?: string;
  branch?: string;
  pullRequest?: number;
  url?: string;
}

export interface ComparisonSummary {
  id: string;
  project: string;
  kind: 'release' | 'candidate' | 'manual';
  old: string;
  new: string;
  passed: boolean;
  risk: { score: number; level: RiskLevel };
  counts: Record<Compatibility | 'suppressed', number>;
  origin: Origin;
  createdBy: string;
  createdAt: string;
  evaluatedAt: string;
}

export interface Comparison extends ComparisonSummary {
  report: ComparisonReport;
}

export interface Project {
  slug: string;
  name: string;
  description: string;
  settings: Settings;
  dependsOn: { service: string; operations?: string[] }[];
  baseline: string | null;
  versions: number;
  latest: ComparisonSummary | null;
  createdAt: string;
}

export interface Version {
  label: string;
  title: string;
  apiVersion: string;
  format: string;
  formatVersion: string;
  operations: number;
  types: number;
  problems: number;
  digest: string;
  baseline: boolean;
  origin: Origin;
  createdBy: string;
  createdAt: string;
}

export interface IgnoreRule {
  id: string;
  match: ChangeMatcher;
  reason: string;
  expires: string | null;
  link: string | null;
  approvedBy: string;
  createdAt: string;
}

export interface StoredAnnotation extends Pick<Annotation, 'note'> {
  id: string;
  match: ChangeMatcher;
  link: string | null;
  author: string;
  createdAt: string;
}

export interface RuleInfo {
  id: string;
  summary: string;
  compatibility: Compatibility;
  severity: Severity;
  direction: 'input' | 'output' | null;
  formats: string[] | null;
  codes: string[];
}

export interface Token {
  id: string;
  name: string;
  role: Role;
  prefix: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface Webhook {
  id: string;
  name: string;
  type: 'generic' | 'slack';
  url: string;
  events: string[];
  active: boolean;
  createdAt: string;
}

export interface Delivery {
  id: string;
  event: string;
  status: 'pending' | 'delivered' | 'failed';
  attempts: number;
  responseStatus: number | null;
  error: string | null;
  createdAt: string;
}

export interface AuditEvent {
  id: string;
  actor: string;
  action: string;
  target: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface Page<T> {
  items: T[];
  next?: string | null;
}

export interface Overview {
  projects: Project[];
  downstream: DownstreamImpact[];
}

export class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly details: string[] = [],
  ) {
    super(message);
  }
}

export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method,
      ...(body !== undefined && {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    });
  } catch {
    throw new RequestError('The server could not be reached.', 0);
  }
  if (response.status === 204) return undefined as T;
  const content = await response.json().catch(() => undefined);
  if (response.ok) return content as T;
  const error = content?.error;
  throw new RequestError(
    error?.message ?? `The server answered with status ${response.status}.`,
    response.status,
    error?.details,
  );
}

export const useMe = () =>
  useQuery({ queryKey: ['me'], queryFn: () => request<Me>('GET', '/me'), retry: false, staleTime: Infinity });

/** Cached under the path, so that every change can invalidate by prefix. */
export const useApi = <T>(path: string | null) =>
  useQuery({ queryKey: ['api', path], queryFn: () => request<T>('GET', path!), enabled: path !== null });

/** Sends a change and refreshes everything on screen. The data is small enough not to be clever about it. */
export function useSend<Input, Result = unknown>(send: (input: Input) => Promise<Result>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: send,
    onSuccess: () => client.invalidateQueries({ queryKey: ['api'] }),
  });
}

const RANK: Role[] = ['viewer', 'publisher', 'editor', 'admin'];

export function useCan(role: Role): boolean {
  const { data } = useMe();
  return data !== undefined && RANK.indexOf(data.role) >= RANK.indexOf(role);
}

export const enc = encodeURIComponent;
