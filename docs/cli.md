# Command line

Install `@apicompare/cli` in your project, or run it with `npx @apicompare/cli`. `apicompare <command> --help` lists all
options.

| Command                                  | Purpose                                                     |
| ---------------------------------------- | ----------------------------------------------------------- |
| `diff <old> <new>`                       | Compare two specifications                                  |
| `check [services…]`                      | Compare the configured services with their baselines        |
| `baseline save \| list \| use \| remove` | Manage stored versions                                      |
| `history <service>`                      | Compare each stored version with the one before             |
| `accept <change-id>`                     | Add an exception for a reviewed change to the configuration |
| `push [services…]`                       | Send specifications to a [server](server.md)                |
| `validate <specs…>`                      | Check that specifications can be read                       |
| `inspect <spec>`                         | Show what APICompare understands                            |
| `impact <spec> <type>`                   | Show what depends on a shared type                          |
| `rules [id]`, `policies`                 | List or explain rules and policies                          |
| `init`, `config-schema`                  | Create a configuration file, print its schema               |

Commands return 0 when the check passed, 1 when a [threshold](configuration.md#thresholds) was exceeded and 2 when they could
not be carried out.

## Comparing

A specification can be a file, a URL or `git:<ref>:<path>`:

```bash
apicompare diff git:v1.4.0:openapi.yaml openapi.yaml
```

`--fail-on` sets what fails: `breaking` (the default), `risky`, `behavioural` or `none`. `--max-risk` limits the risk score.

```bash
apicompare diff old.yaml new.yaml --fail-on risky --max-risk 40
```

For protobuf files, `--import-root` names the directories that imports are resolved against. Without it, the directories
above the file are tried.

## Reports

| Format     | For                                                                     |
| ---------- | ----------------------------------------------------------------------- |
| `text`     | terminals                                                               |
| `json`     | further processing, see the [schema of reports](sdk.md#reports)         |
| `html`     | people. One file without external resources, with filters and dark mode |
| `markdown` | comments and wikis                                                      |
| `sarif`    | GitHub code scanning and other tools that show findings in files        |
| `junit`    | CI systems that show test results                                       |

`--format` selects what is printed, `--output` writes to a file instead, with the format taken from its extension, and
`--report` writes further reports in the same run:

```bash
apicompare check --report html=report.html --report sarif=apicompare.sarif
```

## Baselines and history

`baseline save` stores the current specifications, with everything they refer to, under the version they state. The version
saved last is the baseline for `check`, unless you choose another one with `baseline use`.

```bash
apicompare baseline save orders --label 2026-12
```

```bash
apicompare history orders
```

## Accepting a change

Reports show an id for every change, on the command line with `--verbose`.

```bash
apicompare accept 8cb0efcd8a93377c --reason "The mobile team has migrated" --expires 2027-03-31
```

This adds an entry to `ignore` in the configuration file and keeps its comments.
