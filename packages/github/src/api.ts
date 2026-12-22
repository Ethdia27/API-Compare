export interface GitHubOptions {
  token: string;
  /** `owner/name` */
  repository: string;
  apiUrl?: string;
  fetch?: typeof fetch;
}

export class GitHubError extends Error {
  override readonly name = 'GitHubError';

  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

interface Comment {
  id: number;
  body?: string;
  user?: { type?: string; login?: string } | null;
}

/** The few calls the integration needs. A full client would be the largest dependency of the action. */
export class GitHub {
  constructor(private readonly options: GitHubOptions) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(options.repository)) {
      throw new Error(`"${options.repository}" is not a repository name.`);
    }
  }

  /** Keeps one comment per pull request and key up to date instead of adding a new one with every push. */
  async upsertComment(
    pullRequest: number,
    key: string,
    body: string,
  ): Promise<'created' | 'updated' | 'unchanged'> {
    const marker = `<!-- apicompare:${key.replace(/[^\w.-]/g, '-')} -->`;
    const content = `${marker}\n${body}`;
    const existing = await this.findComment(pullRequest, marker);
    if (!existing) {
      await this.request('POST', `/issues/${pullRequest}/comments`, { body: content });
      return 'created';
    }
    if (existing.body?.replaceAll('\r\n', '\n').trimEnd() === content.trimEnd()) return 'unchanged';
    await this.request('PATCH', `/issues/comments/${existing.id}`, { body: content });
    return 'updated';
  }

  private async findComment(pullRequest: number, marker: string): Promise<Comment | undefined> {
    // Anyone can write the marker, so only comments of bots or of the token's own account count. The token of a
    // workflow belongs to a bot and may not ask who it is.
    const self = await this.call<{ login?: string }>('GET', '/user').catch(() => undefined);
    for (let page = 1; page <= 30; page++) {
      const comments = await this.request<Comment[]>(
        'GET',
        `/issues/${pullRequest}/comments?per_page=100&page=${page}`,
      );
      const found = comments.find(
        (c) =>
          c.body?.startsWith(marker) &&
          (self?.login === undefined ? c.user?.type === 'Bot' : c.user?.login === self.login),
      );
      if (found) return found;
      if (comments.length < 100) return undefined;
    }
    return undefined;
  }

  private request<T>(method: string, path: string, body?: unknown): Promise<T> {
    return this.call(method, `/repos/${this.options.repository}${path}`, body);
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const { token, apiUrl = 'https://api.github.com', fetch: send = fetch } = this.options;
    const response = await send(apiUrl + path, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'apicompare',
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      const { message } = (await response.json().catch(() => ({}))) as { message?: string };
      throw new GitHubError(message ?? `GitHub answered with status ${response.status}.`, response.status);
    }
    return (await response.json()) as T;
  }
}
