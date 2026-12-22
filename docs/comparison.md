# How comparison works

1. **Read.** An adapter turns each specification into the same [representation](architecture.md#the-representation):
   operations, shared types, security schemes. From here on, formats do not matter any more, apart from a few rules that
   only concern one of them.
2. **Match.** Operations are matched by identity, for example method and path, where the names of path parameters do not
   count. What is left over is compared by name and signature to find renamed operations and types.
3. **Compare.** Matching parts are walked in parallel. Shared types are compared once. The result is a list of facts, such
   as "property `Order.total` was removed", each with the direction in which data flows through it and the operations that
   can observe it.
4. **Judge.** One [rule](rules.md) applies to each fact and direction. It determines compatibility and severity and explains
   the consequence.
5. **Apply settings.** Overrides, custom rules, exceptions and notes from the [configuration](configuration.md).
6. **Score and gate.** [Risk scores](risk.md), thresholds and a recommended version number.

The result is a pure function of the two documents and the settings. The only other input is today's date, which decides
whether an exception has expired.

## Classifications

|               | Meaning                                                                                                            | Examples                                                     |
| ------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| `breaking`    | Clients that rely on the old contract will fail.                                                                   | A removed endpoint, a new required field in a request        |
| `risky`       | Whether clients fail depends on how they were written, or the change cannot be judged. Somebody should look at it. | A new enum value in a response, an edited regular expression |
| `behavioural` | Everything remains valid, but something will behave differently.                                                   | A changed default                                            |
| `compatible`  | Existing clients are not affected.                                                                                 | A new optional field                                         |

Severity (`critical`, `high`, `medium`, `low`, `info`) orders changes within a classification.

## Requests and responses

The same edit has opposite effects depending on who reads the data:

| Edit                                     | In a request | In a response |
| ---------------------------------------- | ------------ | ------------- |
| Field becomes required                   | breaking     | compatible    |
| Field becomes optional or nullable       | compatible   | breaking      |
| Enum value added                         | compatible   | risky         |
| Enum value removed                       | breaking     | compatible    |
| Limit tightened, for example `maxLength` | breaking     | compatible    |
| Limit relaxed                            | compatible   | risky         |

A type that is used on both sides is judged for both, and the worse verdict counts. Reports show the verdict per
direction and per endpoint.

For a standalone JSON Schema the direction is unknown, so both are considered.

## Conventions

Where specifications leave room for interpretation, APICompare follows what people practically mean:

- **Clients ignore unknown response fields.** Adding a field to a response is compatible, even if the old schema excluded
  further fields with `additionalProperties: false`. The policy `strict` treats that case as breaking.
- **`properties` without `type`** describes an object. The same applies to other keywords that only make sense for one type.
- **`nullable: true` next to a `$ref`** is honoured in OpenAPI 3.0, although that version tells tools to ignore it.
- **`oneOf` is compared like `anyOf`.** That exactly one alternative matches is not verified.
- **`allOf`** is merged into a single object where possible, so moving fields into a shared base is not a change.
- **Protocol Buffers fields** are matched by number, as on the wire. Renaming a field is risky because JSON and generated code
  use the name. The policy `protobuf-wire` is for APIs where neither matters.
- **GraphQL** type names are visible to clients, so renaming a type is a change there. In the other formats it is not.

## Limits

Constraints that cannot be ordered, such as regular expressions, `not`, `if`/`then` and `patternProperties`, are compared as
text. If the text changes, the change is reported as risky. The same goes for:

- discriminators based on inheritance through `allOf` in OpenAPI
- Avro payloads in AsyncAPI, which are compared as a whole
- `$dynamicRef`, which is treated like `$ref`

Not compared at all:

- extensions and custom options in Protocol Buffers
- vendor extensions (`x-…`)
- files other than the given one and what it refers to. To compare several `.proto` entry files, define a service for each.

APICompare compares what is written down. It cannot see changes in behaviour that the specification does not mention, and
an outdated specification leads to a wrong result.

## Identity of changes

Every change has an id derived from its kind, place and the values before and after. It stays the same as long as the
change does, so an exception for it does not cover a different edit at the same place.
