# Risk scores

A classification says whether clients can break. The risk score, from 0 to 100, says how much attention a change deserves.
It is a sum of points that you can read in every report and change in the [configuration](configuration.md#risk).

## Score of a change

Compatible changes score 0. For all others:

1. **Starting points** by compatibility and severity:

   |             | critical | high | medium | low | info |
   | ----------- | -------- | ---- | ------ | --- | ---- |
   | breaking    | 40       | 30   | 20     | 10  | 5    |
   | risky       | 20       | 15   | 10     | 5   | 2    |
   | behavioural | 15       | 10   | 6      | 3   | 1    |

2. **Factors** that apply to the change:

   | Factor                   | Points | Applies when                                          |
   | ------------------------ | ------ | ----------------------------------------------------- |
   | `endpoint-removed`       | +30    | an endpoint is no longer available under its old name |
   | `input-became-mandatory` | +20    | requests that used to be valid lack a mandatory input |
   | `mandatory-input-added`  | +20    | every client has to send something new                |
   | `authentication-changed` | +20    | authentication or permission requirements changed     |
   | `response-field-removed` | +15    | a field clients may read has disappeared              |
   | `type-changed`           | +15    | a data type changed                                   |
   | `enum-value-removed`     | +10    | an enum value was removed                             |
   | `deprecated-first`       | −15    | the removed element had been deprecated beforehand    |

3. **Reach** (`blast-radius`): 4 points for each doubling of the number of affected endpoints, at most 20. Endpoints for
   which the change is compatible do not count.

The sum is limited to the range from 0 to 100. For example, `Money.amount` changing from an integer to a string, used by four
endpoints:

```text
risk 53 = +30 breaking change of high severity, +15 a data type changed, +8 affects 4 operations
```

## Score of a comparison

The riskiest change counts in full, the next one by half, the one after by a quarter, and so on. One severe change
therefore outweighs many small ones, and several severe ones still add up. Accepted changes do not count.

| Score        | Level    |
| ------------ | -------- |
| 0            | none     |
| below 20     | low      |
| 20 and above | medium   |
| 45 and above | high     |
| 75 and above | critical |

Scores of different services are not added up. A workspace has the score of its riskiest service.
