# @open-meaning/core

The [OpenMeaning](https://github.com/EnterpriseX-Platform/OpenMeaning) format (`openmeaning/1`) and its rules, as a pure
TypeScript library: no database, no model, no file system. One dependency, zod. Runs in Node, a browser or an edge
function.

```ts
import { parseOntology, validateOntology, assertReadOnlySql, coverage, findJoinPath, toOssie, fromOssie } from "@open-meaning/core";
```

| Export | What it does |
|---|---|
| `Ontology`, `Table`, `Entity`, `Relation`, `Metric`, `Manifest`, `parseOntology` | The zod schemas of the format, and a parser. |
| `validateOntology(o)` | Offline checks: references, duplicates, read-only SQL, languages, percents. Returns issues with codes. |
| `assertReadOnlySql(sql)`, `readOnlySqlProblem(sql)` | The token-level read-only guard every query goes through. |
| `rowCountSql`, `keyCheckSql`, `relationCheckSql`, `metricRunSql`, … | The probe queries, per dialect, that prove claims against data. |
| `judgeKey`, `judgeRelation`, `judgeMetricRows` | Turn probe results into a verdict and evidence. |
| `findFamilies(tables)` | Tables of one shape that differ by period (`x`, `x_fy2568`). |
| `coverage(question, o)` | Which metrics, entities, tables, columns and codes a question names, in any language (Thai included). |
| `findJoinPath(o, a, b)`, `joinClause` | The shortest chain of described joins between two tables. |
| `textFilters(sql)`, `closeValues(wanted, stored)`, `similarity(a, b)` | Why a query returned nothing: the text filters in a SELECT, and the stored values nearest to what was asked (character bigrams, so Thai and Chinese work). |
| `toOssie(o)`, `fromOssie(doc)` | Apache Ossie interchange; lossless between OpenMeaning tools. |

See [SPEC.md](https://github.com/EnterpriseX-Platform/OpenMeaning/blob/main/SPEC.md) for the format. Apache-2.0.
