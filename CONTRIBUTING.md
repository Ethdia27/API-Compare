# Contributing

Thank you for helping. By taking part you agree to the [code of conduct](CODE_OF_CONDUCT.md).

## Setting up

You need Node.js 22.12 or later and pnpm 10 (`corepack enable` installs the right version).

```bash
pnpm install && pnpm build
```

| Command                    | Purpose                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------- |
| `pnpm test`                | Unit, integration and property-based tests. They run on the sources, no build needed.       |
| `pnpm test:e2e`            | The dashboard in a browser. Needs `pnpm build` and `pnpm exec playwright install chromium`. |
| `pnpm test:perf`           | Large specifications                                                                        |
| `pnpm lint`, `pnpm format` | Check and fix style with Biome                                                              |
| `pnpm typecheck`           | Types of packages, tests and dashboard                                                      |
| `pnpm generate`            | Rule documentation, licence list, OpenAPI document and Action bundle. Needs `pnpm build`.   |
| `pnpm demo`                | A server with example data                                                                  |

The server tests use an embedded PostgreSQL. Set `TEST_DATABASE_URL` to run them against a real one. `FUZZ_RUNS` and
`ORACLE_RUNS` make the property-based tests search longer.

To work on the dashboard, run `PORT=3000 pnpm demo` and `pnpm --filter @apicompare/dashboard dev` next to each other.

## Finding your way

[docs/architecture.md](docs/architecture.md) describes the packages and how a comparison flows through them. Two rules
keep the design intact:

- `@apicompare/core` has no dependencies, does no I/O and knows no specification format.
- Verdicts are deterministic. Nothing may depend on the order in which a document lists things, on the clock (except for
  the expiry of exceptions, which can be passed in), or on a language model.

## Fixing a wrong verdict

1. Reproduce it with two small specifications in the tests of the format, or in `packages/core/test` when it is not
   specific to a format.
2. Decide where it goes wrong. If the difference is found but judged wrongly, change a rule in `packages/rules`. If it is
   not found, look at the adapter first (`apicompare inspect --json` shows what it understood), then at
   `packages/core/src/diff`.
3. Run `pnpm test`. Files in `tests/golden` record the verdicts for all examples. When they change, check each difference
   and accept them with `pnpm test -u`.

A new situation that deserves its own verdict needs a rule of its own, because each rule has exactly one classification.
Rule ids are part of the public interface: users refer to them in their configuration, so they are not renamed or
reused.

## Pull requests

Keep them focused, explain why and not only what, and run the checks from the
[template](.github/PULL_REQUEST_TEMPLATE.md). For larger changes, please open an issue first.

If a published package changes, run `pnpm changeset` and describe the effect on users. All packages share one version.
Before 1.0, a minor version may contain breaking changes.

A changed classification of a built-in rule can fail builds that passed before, so it needs at least a minor version and
an entry in the changelog.

## Releases

For maintainers. The release workflow is switched off until the repository variable `RELEASES_ENABLED` is `true` and the
secret `NPM_TOKEN` contains a token that may publish `@apicompare/*`. From then on it collects changesets in a pull
request named "Release". Merging it publishes the packages and the container image, creates the GitHub release and moves
the major tag of the Action.
