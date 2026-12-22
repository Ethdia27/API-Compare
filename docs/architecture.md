# Architecture

APICompare is a pnpm workspace of small packages. The comparison engine is at the bottom, depends on nothing, and does not
know that a command line, a server or a dashboard exists.

```text
  dashboard      server      github      cli
      │            │            │         │        applications
      │            └──────┬─────┴─────────┤
      │                  sdk          reporters
      │                   │               │
      │    openapi  asyncapi  graphql  protobuf     adapters
      │        └──┬───┘          │         │
      │      json-schema   rules │         │
      │           │          │   │         │
      └───────────┴──────── core ─────────┘         engine
```

| Package                                      | Contents                                                                                              |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `core`                                       | Representation, comparison, rule engine, risk, thresholds. No dependencies, no I/O, runs in browsers. |
| `rules`                                      | The built-in rules and policies, as data                                                              |
| `json-schema`                                | Adapter for JSON Schema, and the schema conversion that OpenAPI and AsyncAPI share                    |
| `openapi`, `asyncapi`, `graphql`, `protobuf` | Adapters                                                                                              |
| `reporters`                                  | Text, JSON, HTML, Markdown, SARIF, JUnit                                                              |
| `sdk`                                        | Loading files, configuration, projects, stored versions, client for the server                        |
| `cli`                                        | The command `apicompare`                                                                              |
| `github`                                     | The GitHub Action, bundled into [`action/`](../action)                                                |
| `server`                                     | REST API, webhooks, PostgreSQL through Drizzle                                                        |
| `apps/dashboard`                             | React application, served by the server                                                               |

## The representation

Adapters produce an `ApiDocument`, defined in [`ir.ts`](../packages/core/src/ir.ts): operations with parameters, requests,
responses and security, a list of named types, and a few statements about the format, such as whether clients can see type
names. Everything after the adapters works with this model alone.

- **It is plain JSON.** Collections are lists of named entries. Names from a specification are never used as object keys, so a
  property named `__proto__` is nothing special.
- **Shared types stay shared.** A reference remains a reference. That is what makes it possible to report a change once and
  to say which operations it reaches, and it is why recursive types need no special treatment.
- **Nothing gets lost silently.** A constraint the model has no place for goes to `opaque`. If it changes, the change is
  reported for review.
- **It can describe observed traffic.** `semantics.origin` distinguishes specified from observed documents. Nothing produces
  the latter yet.

`apicompare inspect <spec> --json` prints the representation of a specification.

## A comparison

[`compareDocuments`](../packages/core/src/engine.ts) is one synchronous function without side effects:

1. **Index** both documents, so that lookups take constant time.
2. **Match** operations by identity, then find renamed ones by similarity of name and signature.
3. **Diff** what matches. Each pair of named types is compared once per direction, while a usage graph records who refers
   to whom. The result is a list of facts: a code, a place, a direction, the values before and after.
4. **Attribute** facts to operations by following the usage graph backwards.
5. **Assess** each fact with the first rule that applies, then with the overrides and custom rules of the policy.
6. **Group** facts with the same place and values into one change, with a verdict for each direction.
7. **Apply** exceptions and notes, score risks, check thresholds, recommend a version number.
8. **Sort** by a total order.

Facts say _what_ changed and rules say _what that means_. This separation keeps policies simple: they never have to look for
changes, only judge them.

### Determinism

Everything that is not in the arguments is kept out: no clock, except for the expiry date of exceptions, which can be passed
in as `now`; no random numbers; no dependence on the order of lists, except where the format gives order a meaning. Tests
shuffle the example documents and expect an identical report.

### Uncertainty

If the engine cannot decide whether a new constraint accepts everything the old one did, the change is `risky`, never
`compatible`. [`semantic-oracle.test.ts`](../tests/semantic-oracle.test.ts) checks this from the outside. It generates
schemas, changes them at random, asks the engine, and for every change called harmless searches for a value that an independent
JSON Schema validator accepts before and rejects after.

## Input from outside

Specifications are untrusted. Adapters do no I/O. They ask the host for each referenced document, and the host decides what
may be loaded: by default files inside the project only. There are limits on nesting (256 levels), on the number of referenced
documents (1000) and on YAML aliases. The server runs comparisons in worker threads with a time limit.

## Performance

Time and memory grow with the size of the documents, not with the number of paths through them, because each shared type is
compared once. Measured on 4 virtual cores of a Xeon at 2.1 GHz, for reading both versions and comparing them:

| Specification                                          | Time      |
| ------------------------------------------------------ | --------- |
| OpenAPI, 2,500 operations, 500 linked types, 1.2 MB    | 1.1–1.3 s |
| OpenAPI, 600 resources, 1.4 MB                         | 1.3 s     |
| 200 types that each refer to 40 others, recursively    | 0.2 s     |
| A chain of 5,000 types                                 | 0.2 s     |
| 1,500 renamed operations and an enum with 5,000 values | 3.5 s     |

Most of the time is spent on reading YAML and JSON. `pnpm test:perf` runs these cases with generous limits, to catch
algorithms that no longer scale.

## Server

Requests are validated against Zod schemas, from which the OpenAPI document is generated too. The dashboard signs in with a
token and gets a session cookie. It uses the same endpoints as everyone else.

The complete report of each comparison is stored, so it can be shown without computing it again. Comparisons keep their result
when exceptions or settings change, until someone has them evaluated again from the stored specifications. Webhook deliveries are rows in the
database that instances claim with `FOR UPDATE SKIP LOCKED`, so they survive restarts and are not sent by two instances at once.

## Tests

|                                  |                                                                   |
| -------------------------------- | ----------------------------------------------------------------- |
| `packages/*/test`                | Each package on its own                                           |
| `tests/examples.test.ts`         | The verdicts for all examples, compared with recorded ones        |
| `tests/cross-format.test.ts`     | The same edit in different formats gets the same verdict          |
| `tests/semantic-oracle.test.ts`  | Harmless changes are harmless, see above                          |
| `tests/malformed.test.ts`        | Damaged input leads to an error message, never to a crash or hang |
| `tests/large-specs.perf.test.ts` | Large specifications                                              |
| `tests/dashboard.e2e.test.ts`    | The dashboard in a browser                                        |
| `tests/packages.test.ts`         | Packages are ready to be published                                |
