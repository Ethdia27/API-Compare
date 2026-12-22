# Plugins

A plugin can add specification formats, rules, policies and detectors. The
[example](../examples/plugin/routes-plugin.mjs) adds a small format and a rule in about 100 lines.

```js
// my-plugin.mjs
import { definePlugin } from '@apicompare/core';

export default definePlugin({
  name: 'my-plugin',
  rules: [
    {
      id: 'internal-field-removed',
      codes: ['property.removed'],
      when: (fact) => fact.location.path.at(-1)?.startsWith('_') ?? false,
      compatibility: 'compatible',
      severity: 'info',
      summary: 'A field that is internal by convention was removed.',
      explanation: 'Fields starting with an underscore are not part of the contract.',
    },
  ],
});
```

Load it from the configuration file, by path or by package name, or pass it to the [SDK](sdk.md):

```yaml
version: 1
plugins: [./my-plugin.mjs]
```

Plugins are code that runs with the rights of the process. Only load those you trust. The server does not load plugins.

If you only want to change the classification of existing changes, [custom rules](configuration.md#custom-rules) in the
configuration are enough.

## Rules

A rule applies to the change `codes` it lists, optionally limited to a `direction`, to `formats` and by a condition `when`.
Rules of plugins are asked before the built-in ones, and the first match decides.

- `explanation` and `suggestion` can be functions of the change, to mention its details.
- `when` has to be a pure function. If it looked at the time or at files, equal inputs could give different results.
- Ids are unique across all plugins. A prefix helps.

Every entry in the [built-in rules](rules.md) names its change codes, and the JSON report states the `code` of every change.

## Formats

An adapter turns text into the [representation](architecture.md#the-representation):

| Member                     | Purpose                                                            |
| -------------------------- | ------------------------------------------------------------------ |
| `id`, `name`, `extensions` | Identify the format                                                |
| `detect(source)`           | How sure the adapter is, from 0 to 1, that a file is in its format |
| `parse(source, context)`   | Returns an `ApiDocument` or throws a `SpecParseError`              |

Some advice:

- Start with `createDocument()` and `createOperation()`, which fill in everything that is optional.
- Refer to shared types with `{ kind: 'ref', name }` and list them in `types`. Then a change is reported once, with all
  the operations it reaches.
- Put what the representation cannot express into `opaque`. A change there is reported for review and not lost.
- Do not read files. `context.loadExternal(uri)` loads what a document refers to and applies the restrictions of the host.
- Set `source` on operations, types and properties, so that reports and annotations point to the right place.
- `validateDocument()` from the core finds mistakes such as dangling references. Use it in your tests.

## Detectors

A detector sees both documents and all changes found so far, and can add changes that no comparison of single parts would
find, for example that an API lost its last health check. They can have a `code` of your own, together
with a rule for it. Without a rule, a change is reported as risky.

## Policies

`policies` adds policies that can be selected by name. A policy consists of a `name`, `rules` as in the
[configuration](configuration.md#rules) and `customRules`.
