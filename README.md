# APICompare

APICompare finds out whether a new version of an API breaks its clients, before you ship it. It compares two
specifications, explains what each difference means for requests and responses, and fails the build when the change
is not acceptable.

It reads **OpenAPI 3.0 and 3.1, Swagger 2.0, GraphQL, Protocol Buffers, JSON Schema and AsyncAPI**, and can be
used as a command, a GitHub Action, a TypeScript library, or a server with a dashboard for the whole team.

```console
$ apicompare diff orders-v1.yaml orders-v2.yaml
Orders API 1.4.0 → 1.6.0

✖ Breaking (14)
  …
  high     Field amount changed type from integer to string
           at Money › amount
           Clients send integer, which is no longer valid where string is expected.
           → Add a new field with the new type and keep the old one.
           affects GET /orders, GET /orders/{orderId}, GET /orders/{orderId}/receipt and 1 more
           type-incompatible
  …
Risk 100/100 (critical)   Version bump major, but only a minor bump was declared   policy standard
  …
FAILED 14 breaking changes found, none allowed.
```

> **Status:** version 0.1.0, not released yet. The npm packages, the container image and the `v0` tag of the Action
> will exist from the first release on. Until then, [build it from source](#from-source).

## Why another one

- **It knows the direction of data.** Making a field optional is harmless in a request and breaking in a response.
  Every verdict says which of the two it is about.
- **It follows shared types.** A change to `Money` is reported once, with every endpoint it reaches.
- **It explains itself.** Each change names the rule that judged it, the consequence for clients and a way out. Each
  risk score lists the points it consists of. There is no model and no guessing involved: the same input always gives
  the same report.
- **It says when it is not sure.** Constraints it cannot reason about are reported for review and not dropped.
- **Its verdicts are tested against counter-examples.** A test generates random pairs of schemas and uses an independent
  validator to look for values that a change called harmless would break.

## Getting started

Compare two files, URLs or git revisions:

```bash
npx @apicompare/cli diff git:main:openapi.yaml openapi.yaml
```

For repeated use, create a configuration file, store the version your clients use today, and check against it:

```bash
npx @apicompare/cli init
npx @apicompare/cli baseline save
npx @apicompare/cli check
```

The exit code is 0 when the check passes, 1 when a threshold is exceeded and 2 when something went wrong.

### In pull requests

```yaml
# .github/workflows/api.yml
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  api:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - uses: Ethdia27/API-Compare@v0
        with:
          spec: openapi.yaml
```

This compares the specification with the base of the pull request, keeps one comment up to date and marks the changed
lines. See [continuous integration](docs/ci.md) for monorepos, code scanning and other systems.

### As a library

```ts
import { compareSpecs, loadFile } from '@apicompare/sdk';

const report = await compareSpecs(await loadFile('v1.yaml'), await loadFile('v2.yaml'));
for (const change of report.changes) console.log(change.compatibility, change.title, change.explanation);
```

### As a server

```bash
docker compose up -d
```

The server keeps the history of all your APIs, shows which services a change affects, and lets people accept changes
with a reason and an expiry date. See [running the server](docs/server.md).

![A comparison in the dashboard, listing the endpoints a change affects](docs/images/dashboard-endpoints.png)

## Reviewed exceptions

Some breaking changes are fine: nobody calls the endpoint, or both teams have agreed on a date. Accept them where
everyone can see it:

```yaml
# apicompare.config.yaml
version: 1
services:
  - name: orders
    spec: openapi.yaml
    ignore:
      - match: { operation: "DELETE /orders/{orderId}" }
        reason: Deprecated for a year, no calls in the last 60 days.
        expires: 2027-03-31
```

Classifications, thresholds, risk points and complete policies can be [configured](docs/configuration.md) in the same
file, and [plugins](docs/plugins.md) add formats and rules.

## Documentation

|                                            |                                                                 |
| ------------------------------------------ | --------------------------------------------------------------- |
| [How comparison works](docs/comparison.md) | Classifications, conventions, limits of the analysis            |
| [Rules](docs/rules.md)                     | All rules and policies                                          |
| [Risk scores](docs/risk.md)                | How they are calculated and how to change them                  |
| [Configuration](docs/configuration.md)     | The configuration file, baselines, exceptions, several services |
| [Command line](docs/cli.md)                | Commands and report formats                                     |
| [Continuous integration](docs/ci.md)       | GitHub Action and other systems                                 |
| [SDK](docs/sdk.md)                         | Using APICompare from TypeScript                                |
| [Server](docs/server.md)                   | Installation, REST API, webhooks, dashboard                     |
| [Plugins](docs/plugins.md)                 | Adding formats, rules and policies                              |
| [Architecture](docs/architecture.md)       | Packages, internal representation, performance                  |

The [examples](examples) directory has specifications for every format, a configuration for several services, a plugin
and a script.

## From source

You need Node.js 22.12 or later and pnpm 10.

```bash
git clone https://github.com/Ethdia27/API-Compare.git && cd API-Compare
```

```bash
pnpm install && pnpm build
```

```bash
node packages/cli/bin/apicompare.js diff examples/openapi/orders-v1.yaml examples/openapi/orders-v2-breaking.yaml
```

`pnpm demo` starts a server with example data and prints a token for the dashboard.

## Roadmap

Not available yet, in no particular order:

- Comparing recorded traffic with a specification. The internal representation can describe observed APIs, but nothing
  produces such documents so far.
- Comparing the inside of Avro payloads in AsyncAPI, and custom options and extensions in Protocol Buffers.
- Sign-in through an identity provider. The server uses access tokens.

## Contributing

Contributions are welcome, wrong verdicts with a small example most of all. See [CONTRIBUTING.md](CONTRIBUTING.md).
Please report security issues [privately](SECURITY.md).

APICompare is available under the [MIT licence](LICENSE). It uses [third-party packages](THIRD_PARTY_NOTICES.md) under
their own licences.
