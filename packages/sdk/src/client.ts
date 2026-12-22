import type { ComparisonReport, Compatibility, RiskLevel } from '@apicompare/core';
import type { SpecBundle } from './bundle.js';

/** Where a specification came from. Shown next to results, never interpreted. */
export interface RemoteOrigin {
  commit?: string | undefined;
  branch?: string | undefined;
  pullRequest?: number | undefined;
  url?: string | undefined;
}

export interface RemoteComparison {
  id: string;
  project: string;
  kind: 'release' | 'candidate' | 'manual';
  old: string;
  new: string;
  passed: boolean;
  risk: { score: number; level: RiskLevel };
  counts: Record<Compatibility | 'suppressed', number>;
  origin: RemoteOrigin;
  createdBy: string;
  createdAt: string;
  evaluatedAt: string;
}

export interface RemoteVersion {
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
  origin: RemoteOrigin;
  createdBy: string;
  createdAt: string;
}

export interface RemoteProject {
  slug: string;
  name: string;
  description: string;
  baseline: string | null;
  versions: number;
  latest: RemoteComparison | null;
  createdAt: string;
}

export interface ClientOptions {
  /** Address of the server, for example `https://apicompare.example.com`. */
  url: string;
  token: string;
  fetch?: typeof fetch;
  /** Milliseconds. */
  timeout?: number;
}

export class ApiError extends Error {
  override readonly name = 'ApiError';

  constructor(
    message: string,
    /** Zero when the server could not be reached. */
    readonly status: number,
    readonly code: string,
    readonly details: string[] = [],
  ) {
    super(message);
  }
}

/** Client for the REST API of `@apicompare/server`. */
export class ApiCompareClient {
  private readonly base: string;

  constructor(private readonly options: ClientOptions) {
    if (!/^https?:\/\//.test(options.url)) throw new Error('The server address must start with http(s)://.');
    this.base = `${options.url.replace(/\/+$/, '')}/api/v1`;
  }

  me(): Promise<{ name: string; role: string; team: { slug: string; name: string } }> {
    return this.request('GET', '/me');
  }

  async projects(): Promise<RemoteProject[]> {
    return (await this.request<{ items: RemoteProject[] }>('GET', '/projects')).items;
  }

  project(slug: string): Promise<RemoteProject> {
    return this.request('GET', `/projects/${encodeURIComponent(slug)}`);
  }

  createProject(input: { slug: string; name: string; description?: string }): Promise<RemoteProject> {
    return this.request('POST', '/projects', input);
  }

  /** Stores a released version. Uploading identical content again has no effect. */
  uploadVersion(
    project: string,
    input: { spec: SpecBundle; label?: string; baseline?: boolean; origin?: RemoteOrigin },
  ): Promise<{ version: RemoteVersion; created: boolean; comparison: RemoteComparison | null }> {
    return this.request('POST', `/projects/${encodeURIComponent(project)}/versions`, input);
  }

  /** Compares an unreleased specification, or a stored version, with the baseline or another version. */
  compare(
    project: string,
    input: { old?: string; origin?: RemoteOrigin } & ({ spec: SpecBundle } | { new: string }),
  ): Promise<RemoteComparison & { report: ComparisonReport }> {
    return this.request('POST', `/projects/${encodeURIComponent(project)}/comparisons`, input);
  }

  comparison(project: string, id: string): Promise<RemoteComparison & { report: ComparisonReport }> {
    return this.request(
      'GET',
      `/projects/${encodeURIComponent(project)}/comparisons/${encodeURIComponent(id)}`,
    );
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const send = this.options.fetch ?? fetch;
    let response: Response;
    try {
      response = await send(this.base + path, {
        method,
        headers: {
          authorization: `Bearer ${this.options.token}`,
          accept: 'application/json',
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.options.timeout ?? 120_000),
        // A redirect could carry the token to another host.
        redirect: 'error',
      });
    } catch (error) {
      const { message, cause } = error as Error;
      const reason = cause instanceof Error ? cause.message : message;
      throw new ApiError(
        `The server at ${this.options.url} could not be reached: ${reason}`,
        0,
        'unreachable',
      );
    }
    const text = await response.text();
    let content: unknown;
    try {
      content = JSON.parse(text);
    } catch {
      throw new ApiError(
        `${this.options.url} answered with status ${response.status} and no JSON. Is it an APICompare server?`,
        response.status,
        'unexpected_response',
      );
    }
    if (response.ok) return content as T;
    const { error } = content as { error?: { code?: string; message?: string; details?: string[] } };
    throw new ApiError(
      error?.message ?? `The server answered with status ${response.status}.`,
      response.status,
      error?.code ?? 'unknown',
      error?.details,
    );
  }
}
