# Server

The server keeps the versions of all your APIs, compares every candidate with what clients use today, and shows the
results in a dashboard. Everything in the dashboard is also available through the [REST API](#rest-api).

## Installation

With Docker Compose, create a file named `.env` next to [docker-compose.yml](../docker-compose.yml):

```ini
POSTGRES_PASSWORD=<random>
BOOTSTRAP_TOKEN=apc_<at least 32 random letters and digits>
```

`openssl rand -hex 24` is a good source for both. Then start it:

```bash
docker compose up -d
```

Open <http://localhost:3000> and sign in with the value of `BOOTSTRAP_TOKEN`. It creates the first team while the
database is empty and has no effect afterwards.

> There is no published image before the first release. Until then, Compose builds it from the checkout, which takes a few
> minutes.

The image also runs without PostgreSQL. It then uses an embedded database in the volume `/data`, which is fine for trying
it out and for small teams, but works for a single instance only:

```bash
docker run -p 3000:3000 -v apicompare:/data -e BOOTSTRAP_TOKEN=apc_… ghcr.io/ethdia27/apicompare-server
```

From a checkout, `pnpm build` and then `DATABASE_URL=postgres://… node packages/server/bin/apicompare-server.js` do the same.

### Settings

| Variable                            | Default                     | Meaning                                                                                 |
| ----------------------------------- | --------------------------- | --------------------------------------------------------------------------------------- |
| `DATABASE_URL`                      | `pglite:/data` in the image | `postgres://…`, `pglite:<directory>` or `pglite:memory`                                 |
| `PUBLIC_URL`                        |                             | Address people use, for links in webhooks and secure cookies                            |
| `HOST`, `PORT`                      | `0.0.0.0`, `3000`           |                                                                                         |
| `BOOTSTRAP_TOKEN`, `BOOTSTRAP_TEAM` |                             | First administrator token and team                                                      |
| `TRUST_PROXY`                       | `false`                     | Set to `true` behind a reverse proxy, so that rate limits see the address of the client |
| `RATE_LIMIT_PER_MINUTE`             | `600`                       | Requests per client address                                                             |
| `MAX_BODY_MB`                       | `32`                        | Largest upload                                                                          |
| `WORKERS`                           | CPU cores − 1               | Threads for comparisons                                                                 |
| `COMPARISON_TIMEOUT_SECONDS`        | `60`                        |                                                                                         |
| `ALLOW_PRIVATE_WEBHOOKS`            | `false`                     | Allows webhooks to addresses in private networks                                        |
| `LOG_LEVEL`                         | `info`                      |                                                                                         |

### Operation

- The server speaks HTTP. Put a proxy in front of it that terminates TLS.
- The database schema is updated at the start. `apicompare-server migrate` does only that.
- `/healthz` says whether the process runs, `/readyz` whether it reaches the database.
- All state is in the database. With PostgreSQL, several instances can run next to each other.
- `apicompare-server create-token --team <slug> --name <name> --role admin` helps if every token is lost.

## Access

People and machines use access tokens, created under _Settings_. A token belongs to one team and is shown once. The server
stores only a hash.

| Role        | May                                                                              |
| ----------- | -------------------------------------------------------------------------------- |
| `viewer`    | read everything                                                                  |
| `publisher` | also upload versions and compare candidates. For CI.                             |
| `editor`    | also create projects, change their settings, accept changes and choose baselines |
| `admin`     | also manage tokens, webhooks and team settings, and delete projects and versions |

Changes to settings, tokens, exceptions and baselines are recorded in an audit log.

There are no user accounts or single sign-on yet. Give each person a token of their own, so that it can be revoked and the
audit log shows who did what.

## Working with it

1. **Publish** each released version: `apicompare push --server <url> --create`. It becomes the baseline.
2. **Compare** candidates in pull requests: `apicompare push --candidate`. The command fails when the comparison does.
3. **Review** the result in the dashboard. An editor can accept single changes with a reason and an expiry date, and
   the comparison is evaluated again at once. Other comparisons keep their result until you evaluate them again.

See [continuous integration](ci.md#with-a-server) for a workflow. Pushed specifications contain every file they refer to,
so the server never has to fetch anything.

Settings exist for the team and for each project, with the same meaning as in the [configuration file](configuration.md).
The server uses its own settings and ignores those in the repository, except for `spec`, `project` and the like, which
`push` needs to find the files. It cannot load plugins.

## REST API

The API is described by an OpenAPI document that every server provides under `/api/openapi.json` and that is also
[in the repository](../packages/server/openapi.json). Send the token as `Authorization: Bearer apc_…`.

```bash
curl -H "Authorization: Bearer $APICOMPARE_TOKEN" https://apicompare.example.com/api/v1/overview
```

| Path below `/api/v1`                      |                                                                      |
| ----------------------------------------- | -------------------------------------------------------------------- |
| `/overview`                               | Latest result of every project and the consumers affected            |
| `/projects`, `/projects/{project}`        | Projects                                                             |
| `…/versions`, `…/baseline`                | Upload and list versions, choose the baseline                        |
| `…/comparisons`, `…/comparisons/{id}`     | Compare a candidate or stored version, read results                  |
| `…/comparisons/{id}/report?format=html`   | The report as `json`, `html`, `markdown`, `sarif`, `junit` or `text` |
| `…/ignore-rules`, `…/annotations`         | Exceptions and notes                                                 |
| `/webhooks`, `/tokens`, `/team`, `/audit` | Administration                                                       |
| `/rules`, `/policies`                     | The built-in rules and policies                                      |

Errors have the form `{ "error": { "code": "…", "message": "…", "details": [] } }`, where `details` is optional. From TypeScript, use the [client](sdk.md#server).

## Webhooks

| Event                                    | Sent when                           |
| ---------------------------------------- | ----------------------------------- |
| `version.created`                        | a version was uploaded              |
| `baseline.changed`                       | another version became the baseline |
| `comparison.passed`, `comparison.failed` | a candidate or version was compared |

Webhooks of type _Slack_ send a message that Slack and compatible chat systems understand. All others receive:

```json
{
  "id": "…",
  "event": "comparison.failed",
  "createdAt": "2026-12-22T09:30:00.000Z",
  "team": "…",
  "message": "…",
  "url": "https://apicompare.example.com/…",
  "data": {}
}
```

`message` is a sentence for people, and `data` depends on the event. Failed deliveries are repeated up to five times over about
three hours, so a receiver can get the same event twice. `x-apicompare-delivery` is the same for each attempt.

Verify the signature before you trust a request:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

function isGenuine(headers, rawBody, secret) {
  const timestamp = headers['x-apicompare-timestamp'];
  const expected = `sha256=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')}`;
  const received = headers['x-apicompare-signature-256'] ?? '';
  const fresh = Math.abs(Date.now() / 1000 - Number(timestamp)) < 300;
  return (
    fresh &&
    received.length === expected.length &&
    timingSafeEqual(Buffer.from(received), Buffer.from(expected))
  );
}
```
