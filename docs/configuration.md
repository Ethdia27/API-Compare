# Configuration

`apicompare init` finds the specifications in a directory and writes `apicompare.config.yaml`. Files named
`apicompare.config.yml` and `apicompare.config.json` work too. Commands look for the file in the current directory and the
ones above. Paths in it are relative to the file.

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/Ethdia27/API-Compare/main/docs/config.schema.json
version: 1
policy: standard
services:
  - name: orders
    spec: services/orders/openapi.yaml
```

With the first line, editors that support it complete and check the file. `apicompare config-schema` prints the same schema.

## Services

| Key           | Meaning                                                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `name`        | Name in reports and on the command line                                                                                  |
| `spec`        | The current specification                                                                                                |
| `baseline`    | What to compare with, see below. The default is `stored`.                                                                |
| `format`      | `openapi`, `graphql`, `protobuf`, `json-schema`, `asyncapi` or the format of a plugin. Only needed when detection fails. |
| `dependsOn`   | Services this one calls                                                                                                  |
| `importRoots` | Directories that protobuf imports are resolved against                                                                   |
| `project`     | Project on the [server](server.md), derived from the name by default                                                     |

A service can also have any of the settings below. They are combined with those of the whole file: single values replace
the general ones, maps are merged, and lists are appended.

One entry can stand for many services. `*` matches within one directory level:

```yaml
services:
  - name: "*"
    spec: services/*/openapi.yaml
```

### Baselines

| Value                              | Compares with                                   |
| ---------------------------------- | ----------------------------------------------- |
| `stored`                           | the version saved by `apicompare baseline save` |
| `stored:1.4.0`                     | a certain saved version                         |
| `git:main`                         | the same file on another branch, tag or commit  |
| `git:v1.4.0:api/openapi.yaml`      | a file under a different path                   |
| `../old/openapi.yaml`, `https://…` | a file or address                               |

Stored versions are kept in `.apicompare/`, or the directory named by `store`. Commit it if you want the history to be part
of the repository.

### Dependencies

```yaml
services:
  - name: storefront
    spec: storefront/openapi.yaml
    dependsOn:
      - catalog
      - service: orders
        operations: ["GET /orders*"]
```

When `orders` changes incompatibly and one of the listed operations is affected, reports name `storefront` as an affected
consumer, and the services that depend on `storefront` in turn.

## Policies

`policy` selects how strictly changes are judged: `standard`, `strict`, `lenient` or `protobuf-wire`. See
[rules](rules.md) for the differences.

## Rules

```yaml
rules:
  response-enum-value-added: compatible
  field-deprecated: "off"
  server-removed: { compatibility: breaking, severity: high }
  "graphql-directive-*": "off"
```

The keys are rule ids, with `*` as a wildcard. An exact id wins over a pattern. Reports mention names that match no rule.
Quote `'off'`, because some YAML tools read it as `false`.

### Custom rules

A custom rule reclassifies the changes it matches, whatever rule judged them before. They apply in order.

```yaml
customRules:
  - id: internal-api
    match: { operation: "* /internal/*" }
    set: { compatibility: compatible }
    reason: Deployed together with its only client.
```

## Matching changes

`match` selects changes in custom rules, exceptions, notes and risk factors. All given conditions have to hold, and a list means
"one of these".

| Condition                                | Compared with             | Example                      |
| ---------------------------------------- | ------------------------- | ---------------------------- |
| `operation`                              | affected operations       | `GET /orders/*`              |
| `type`                                   | the shared type           | `Order`                      |
| `path`                                   | the place inside the type | `address.city`               |
| `rule`                                   | rule id                   | `response-*`                 |
| `code`                                   | kind of change            | `property.removed`           |
| `category`                               | `endpoint`, `security`, … | `security`                   |
| `compatibility`, `severity`, `direction` | the verdict               | `breaking`, `high`, `output` |
| `id`                                     | exactly this change       | `8cb0efcd8a93377c`           |

The first five allow `*`. The JSON report shows these values for every change,
and `apicompare diff --verbose` the ones needed most often.

## Exceptions

```yaml
ignore:
  - match: { type: LegacyAddress }
    reason: Only used by the import job, which is updated in the same release.
    approvedBy: orders-team
    expires: 2027-03-31
    link: https://example.com/tickets/42
```

A reason is mandatory. Accepted changes stay in reports but no longer count. Reports mention exceptions that have expired
or match nothing, so that you can remove them.

An exception for an operation hides a change in a shared type only if it covers every operation the change affects. Ignoring
`GET /internal/*` does not hide that the same change breaks `GET /orders`.

`apicompare accept <change-id> --reason "…"` adds an exception for a single change.

Notes work the same way without affecting the result:

```yaml
annotations:
  - match: { type: Money }
    note: See the migration guide.
    author: orders-team
```

## Thresholds

```yaml
thresholds:
  maxBreaking: 0 # the default
  maxRisky: 5
  maxBehavioural: 10
  maxRiskScore: 60
  failOnSeverity: critical
```

A comparison fails when any limit is exceeded. Only `maxBreaking` has a default. To lift it, for example because the risk
score alone should decide, set `maxBreaking: null`. `--fail-on` and `--max-risk` override the limits on the command line.

## Risk

```yaml
risk:
  points:
    deprecated-first: -25
    type-changed: 0 # switches the factor off
  factors:
    - id: checkout
      points: 25
      reason: part of the checkout
      match: { operation: "* /checkout/*" }
  blastRadius: { perDoubling: 6, max: 30 }
  decay: 0.5
  levels: { critical: 80 }
```

See [risk scores](risk.md) for the defaults.

## Other settings

| Key                     | Meaning                                                                                 |
| ----------------------- | --------------------------------------------------------------------------------------- |
| `strict`                | Fail when a specification contains errors instead of comparing what could be understood |
| `includeDocumentation`  | Report changed descriptions too                                                         |
| `plugins`               | [Plugins](plugins.md) to load: packages, or files starting with `./`                    |
| `allowRemoteReferences` | Follow references to `http(s)` addresses inside specifications                          |
| `store`                 | Directory of stored versions                                                            |
| `server`                | Address of the server for `apicompare push`                                             |
