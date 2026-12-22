# Continuous integration

## GitHub Action

```yaml
name: API
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  compare:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - uses: Ethdia27/API-Compare@v0
```

If the repository has a [configuration file](configuration.md), the Action checks the services in it. For a single
specification without one, use the input `spec`.

In a pull request the Action compares with the base commit, which it fetches when needed. It then

- keeps one comment with the result up to date,
- marks breaking and risky changes in the files of the pull request,
- writes the result to the summary of the run,
- and fails when a threshold is exceeded.

Pull requests from forks have a token without write access. The Action then leaves out the comment and says so in the log.

### Inputs

| Input                                                                           | Meaning                                                                                         |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `spec`, `name`                                                                  | A single specification and its display name                                                     |
| `config`, `services`                                                            | Configuration file, and which of its services to check                                          |
| `against`                                                                       | What to compare with. The base commit in pull requests, elsewhere the baseline of each service. |
| `policy`, `fail-on`, `max-risk`                                                 | Override the configuration                                                                      |
| `comment`, `annotations`                                                        | `false` switches them off                                                                       |
| `comment-key`                                                                   | Keeps the comments of several jobs apart                                                        |
| `report-html`, `report-json`, `report-sarif`, `report-junit`, `report-markdown` | Files to write reports to                                                                       |
| `working-directory`                                                             | Directory to run in                                                                             |
| `token`                                                                         | Token for the comment, by default the one of the workflow                                       |

Outputs are `passed`, `breaking`, `risky`, `behavioural`, `compatible`, `risk-score`, `risk-level`, and the paths of the
reports under the names of the inputs.

### Reports as artefacts and in code scanning

```yaml
- uses: Ethdia27/API-Compare@v0
  id: api
  with:
    report-html: api-report.html
    report-sarif: api.sarif
- uses: actions/upload-artifact@v4
  if: always()
  with:
    name: api-report
    path: api-report.html
- uses: github/codeql-action/upload-sarif@v3
  if: always()
  with:
    sarif_file: api.sarif
```

Uploading SARIF needs the permission `security-events: write`.

### Comparing with the last release

A pull request can be harmless on its own while the sum of several is not. To compare with what clients use, name the
release instead of the base commit:

```yaml
- uses: actions/checkout@v5
  with:
    fetch-depth: 0
- run: echo "tag=$(git describe --tags --abbrev=0)" >> "$GITHUB_OUTPUT"
  id: last
- uses: Ethdia27/API-Compare@v0
  with:
    spec: openapi.yaml
    against: git:${{ steps.last.outputs.tag }}
```

### Security

The configuration, including plugins, comes from the pull request and is executed. That is safe with `pull_request`. Do not
use `pull_request_target` with a checkout of the pull request's head. See [SECURITY.md](../SECURITY.md).

## Other systems

The command line works everywhere Node.js does. For GitLab:

```yaml
api:
  image: node:24
  script:
    - git fetch origin "$CI_MERGE_REQUEST_TARGET_BRANCH_NAME"
    - npx @apicompare/cli check --against git:FETCH_HEAD --report junit=api.xml --report html=api.html
  artifacts:
    when: always
    paths: [api.html]
    reports:
      junit: api.xml
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
```

## With a server

With a [server](server.md), candidates and releases are recorded for everyone to see, and exceptions are managed there.
Create a token with the role `publisher` and provide it as `APICOMPARE_TOKEN`.

```yaml
- run: npx @apicompare/cli push --candidate --server https://apicompare.example.com
  if: github.event_name == 'pull_request'
  env:
    APICOMPARE_TOKEN: ${{ secrets.APICOMPARE_TOKEN }}
- run: npx @apicompare/cli push --server https://apicompare.example.com
  if: github.ref == 'refs/heads/main'
  env:
    APICOMPARE_TOKEN: ${{ secrets.APICOMPARE_TOKEN }}
```

`push --candidate` returns 1 when the comparison fails, like `check`. The address can be given as `server` in the
configuration instead.
