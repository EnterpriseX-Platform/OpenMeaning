# The OpenMeaning format, `openmeaning/1`

An OpenMeaning ontology says what the data in a SQL database means: what each table and column holds, which business objects
the rows are, how tables join, and how the figures people ask about are computed. It is written for two readers: a
person reviewing it in a pull request, and an AI agent that reads it before it writes SQL.

Three ideas run through the format:

1. **Meaning is checked against the data.** A key is a key only if it is unique on the data. A join is a join only if
   its values meet. A metric is a metric only if its query returns one number. Evidence of the last check is kept next
   to what it proves.
2. **A person decides what is true.** Anything a tool proposes is a `draft` until a person sets it to `published`.
   Agents are served published definitions only, unless they are explicitly given drafts.
3. **It is plain files in git.** YAML, one object per file, so a review is a diff and history is `git log`.

The machine-readable form of this document is the JSON Schemas in [`spec/schema/`](spec/schema), generated from the
reference implementation in [`packages/core/src/schema.ts`](packages/core/src/schema.ts). Where they differ, the
schemas win and this document is a bug.

## Layout

```
ontology/
  openmeaning.yaml        the manifest
  tables/<table>.yaml       one per table or view
  entities/<id>.yaml        one per business entity
  metrics/<id>.yaml         one per governed metric
  relations.yaml            every relation, under `relations:`
  objects/<id>.yaml         one per object type, read from a named source
  documents/<id>.yaml       one per document type, in a documents source
```

Only the manifest is required. File names other than the manifest and `relations.yaml` carry no meaning: the object
is identified by the `name` or `id` inside it. A table named `finance.gl_lines` is conventionally stored as
`tables/finance.gl_lines.yaml`.

To have an editor check a file as it is typed, start it with the schema for its kind:

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/EnterpriseX-Platform/OpenMeaning/main/spec/schema/table.json
```

## Common types

| Type | Form |
|---|---|
| **Text** | A string, or a map of language tag to string: `{ en: Budget, th: งบประมาณ }`. A plain string is in the manifest's first language. Language tags are BCP 47 (`en`, `th`, `pt-BR`). |
| **Aliases** | Other names people use: a list of phrases, or a map of language tag to a list. |
| **Id** | Lower-case letters, digits and `_`, starting with a letter, at most 64 characters. |
| **status** | `draft` (proposed, not reviewed), `published` (a person vouches for it), `deprecated` (kept for history; never served or checked). Default `draft`. |
| **source** | `defined` (written by a person), `suggested` (proposed by a tool), `imported` (converted from another format). Default `defined`. A person editing a suggestion leaves `source` as it is; `status` is what records the review. |
| **extensions** | A map of vendor name to anything: room for a tool's own data. Readers ignore vendors they do not know. |

Unknown keys are errors everywhere else, so a misspelt `descripton` is caught instead of silently ignored.

## Manifest: `openmeaning.yaml`

```yaml
spec: openmeaning/1          # required, exactly this
name: thai-budget-example      # required
description: { en: ..., th: ... }
languages: [en, th]            # default [en]; the first is the default language
dialect: sqlite                # postgres | mysql | sqlite | duckdb | snowflake | bigquery | other
```

`dialect` is the SQL dialect metric queries are written in. `sources` names the places object types are read
from; see [Object type](#object-type-objectsidyaml).

## Table: `tables/<table>.yaml`

```yaml
name: budget_requests          # required; as the database names it, schema-qualified if needed (finance.gl_lines)
description: { en: Budget requests for FY2569, th: คำของบประมาณ ปีงบประมาณ 2569 }
grain: { en: one budget request in one fiscal year }   # what one row is
family: { id: budget_requests, period: current }       # see Families
columns:
  - name: budget_class         # required
    type: text                 # text | integer | number | boolean | date | datetime | unknown
    meaning: { en: Expenditure class, th: งบรายจ่าย }
    unit: THB                  # free text: THB, items, km, days
    format: currency           # number | currency | percent (a percent column holds fractions: 0.25 = 25%)
    values:                    # what coded values mean
      INV: { en: Investment, th: งบลงทุน }
    time: true                 # the column holds a date or a period
    sensitivity: pii           # pii | financial | health | secret
    status: published          # a column may differ from its table
status: published
```

A table may list only some of its columns. `check` warns about columns in the database that the file does not
describe, and fails on described columns that no longer exist.

## Entity: `entities/<id>.yaml`

A business object: one row of a table is one of it.

```yaml
id: agency
label: { en: Agency, th: หน่วยงาน }
description: { en: A government agency that asks for and spends budget }
aliases: { en: [department, office], th: [หน่วยรับงบประมาณ, ส่วนราชการ] }
table: agencies                # required
key: [agency_code]             # required; must be unique and never null on the data
labelColumn: name_en           # the column a person recognises a row by
evidence: { checkedAt: ..., rows: 24, distinct: 24, nulls: 0 }
status: published
version: 1                     # raise it when the meaning changes
```

## Relation: in `relations.yaml`

```yaml
relations:
  - from: { table: budget_requests, columns: [agency_code] }
    to: { table: agencies, columns: [agency_code] }
    cardinality: many_to_one   # many_to_one (default) | one_to_one | one_to_many
    label: { en: submitted by, th: ยื่นโดย }
    evidence: { checkedAt: ..., rowsChecked: 420, matchRate: 1, fromUnique: false, toUnique: true, sampled: true }
    status: published
```

A relation's identity is its `id` if given, else `from_table(cols)->to_table(cols)`:
`budget_requests(agency_code)->agencies(agency_code)`. Two relations with the same identity are an error.
Many-to-many joins are not relations; describe the bridge table and its two relations instead.

## Metric: `metrics/<id>.yaml`

A governed figure: the reviewed way to compute a number people ask about.

```yaml
id: approval_rate
label: { en: Approval rate, th: อัตราการอนุมัติ }
shortLabel: { en: Approved }
definition: { en: Share of the requested amount that was approved, over requests already decided }
aliases: { en: [approved share], th: [สัดส่วนที่อนุมัติ] }
excludes: { en: [request count] }   # phrases that look like this metric but are not
unit: percent                  # currency | percent | count | days | number
currency: THB                  # ISO 4217, for unit: currency
sql: >-
  SELECT SUM(approved_thb) * 1.0 / NULLIF(SUM(requested_thb), 0) AS value
  FROM budget_requests WHERE status <> 'pending'
tables: [budget_requests]      # every table the query reads
scope: { en: "FY2569, decided requests" }
target: 0.8
direction: higher              # higher | lower: which way is better
evidence: { checkedAt: ..., value: 0.836 }
status: published
version: 1
```

The query contract:

- One read-only statement in the manifest's dialect, starting with `SELECT` or `WITH` (see [Read-only SQL](#read-only-sql)).
- It returns exactly one row with a numeric column named `value`.
- A percent is a fraction: `0.744` means 74.4%, and so is a percent `target`.
- No parameters, `LIMIT` or `ORDER BY`. A figure per period or per segment is a separate metric, or a table.

## Object type: `objects/<id>.yaml`

An object type is a business object a runtime reads live from a named source: an invoice in the ERP, a customer in
the CRM. Entities describe one database; object types can span several, and they are what `openmeaning release`
compiles. Sources are declared in the manifest by name only:

```yaml
# openmeaning.yaml
sources:                       # names and references, never credentials
  erp: { dialect: postgres, connection: erp-finance }
  crm: { dialect: postgres, connection: crm-main }
```

`connection` is a registration a runtime resolves (EnterpriseX Connect, or a local connection on a desktop); it may
only hold letters, digits, `_`, `.` and `-`, so a URL or password cannot be written there. `kind` is `database`
(default) or `documents`. A source name is part of every identity a runtime derives: treat it as permanent.

```yaml
id: invoice
label: { en: Invoice, th: ใบแจ้งหนี้ }
storage: virtual               # virtual (read live) | cached | replicated | native
source: erp                    # a source in the manifest
table: invoices                # described in tables/
key: [invoice_id]              # properties that identify one object
freshnessSeconds: 300          # how old a read may be before it is stale
properties:
  invoice_id:    { column: invoice_id }
  amount:        { money: { amount: amount, currency: currency_code }, sensitivity: confidential }
  status:        { column: payment_status, values: [open, paid, overdue] }
  customer_code: { column: customer_code }
  terms_days:    { fact: true, type: integer, authority: ontology }   # known only from reviewed facts
links:
  - id: customer
    to: customer
    cardinality: many_to_one   # many_to_one | one_to_one | one_to_many | many_to_many
    match: { from: customer_code, to: customer_code }   # a property on each side
    inverse: { id: invoices, label: { en: Invoices } }
actions:                       # modeled only; a runtime runs them through an approved executor
  - { id: request_review, executor: oneweb.finance.review, approval: required }
status: published
```

| Key | Rule |
|---|---|
| `properties.*` | Exactly one of `column`, `money` or `fact: true`. Optional `type`, `label`, `aliases`, `values`. |
| `money` | `amount` plus exactly one of `currency` (a column of ISO 4217 codes) or `currencyCode` (`THB`). Never a float. |
| `sensitivity` | `public`, `internal` (default), `confidential` or `restricted`. |
| `authority` | `source` (default): the live value wins over a reviewed fact. `ontology`: the reviewed fact wins. |
| `key` | Properties that read a column. |
| `links[]` | Exactly one of `match` (properties that read columns), `via: { table, from, to }` (a link table in the same source, for `many_to_many`) or `viaFacts: true` (edges exist only as reviewed facts). |
| `inverse` | A name for the other direction; it must not clash with the target's own links or properties. |

## Document type: `documents/<id>.yaml`

A document type is a kind of document in a source of kind `documents` (a document store such as Grephi): contracts,
purchase orders. It says what is known about each document from the store's metadata, and what a reader (a model or
a person) may propose from its content. Proposals become facts only after a person verifies them; the content itself
never enters the ontology or a release.

```yaml
# openmeaning.yaml
sources:
  docs: { kind: documents, connection: grephi-finance }
```

```yaml
id: contract
label: { en: Contract, th: สัญญา }
source: docs                    # a source of kind documents
match: { field: type, equals: contract }   # which documents are of this type
metadata:                       # read from the store's metadata, never the file
  title:     { field: title }
  signed_on: { field: signed_date, type: date }
extract:                        # what may be proposed, and where it lands
  - target: invoice.contract    # a viaFacts link to this document type
    hint: { en: Invoice numbers this contract covers }
  - target: customer.payment_terms_days   # a fact: true property
    range: [0, 365]
    hint: { en: Payment terms in days }
status: published
```

| Key | Rule |
|---|---|
| `source` | A source of kind `documents`. |
| `metadata.*` | A metadata field of the store. `document_id` is reserved: every document type has it, the store's id. |
| `extract[].target` | `<object>.<property>` where the property is `fact: true`, or `<object>.<link>` where the link is `viaFacts: true` and points at this document type. |
| `extract[].range` | For an `integer` or `number` property: the lowest and highest value a proposal may have. |

Object types link to a document type with `viaFacts: true` only, since the data holds no key for it.

## Release: `openmeaning-release/0`

`openmeaning release` compiles the published object types of one folder into one JSON document, the only thing a
runtime such as PureMeaning loads. Its schema is [spec/schema/release.json](spec/schema/release.json). The compiler:

- writes every text as a language map, and every alias list per language;
- writes each link in each direction it can be followed: `<object>.<link>`, and its inverse with the cardinality
  flipped, each naming the other as `inverse`;
- builds `names`: every id, label and alias, normalized (Unicode NFC, lower case, single spaces), per language, to
  the objects, properties (`invoice.amount`) and links it names. Ids are under the first language. A name can name
  several things;
- compiles each document type to an object over its documents source (entity `documents`, key `document_id`, its
  metadata as properties), and lists it under `documents` with its `match` and its `extract` targets, each marked
  `property` (with its type) or `link`. A release with no document types has no `documents` field;
- keeps only the sources the objects use, and only `published` objects (`--include-drafts` for a preview);
- hashes it: SHA-256 of the canonical JSON without `hash` (keys sorted by their UTF-8 bytes, no whitespace),
  written `sha256:<hex>`. The same folder, version and compiler always give the same hash.

Field names in a release are `snake_case`. A runtime rejects fields it does not know, so a new optional field is a
new compiler and a regenerated runtime, never a silent difference. A change that alters an existing field is
`openmeaning-release/1`.

## Evidence

Evidence records the last check of a claim against the data: when, and what was seen. Tools write it; people do not
need to. It is a record, not a promise: `check` proves the claim again every time it runs.

## Families

Tables of the same columns that differ by period are one family: `budget_requests` (current) and
`budget_requests_fy2568`. Each member says `family: { id, period }`. Tools recognise period suffixes `_fyNNNN`,
`_YYYY`, `_YYYY_MM`, `_YYYYqN` and archive suffixes (`_archive`, `_old`, `_backup`). The table without a suffix is the
`current` period. An agent reads a family as one series instead of picking a member by its name.

## Rules

### Validation (offline)

`openmeaning validate` and `validateOntology()`. Errors make the ontology unusable; warnings are worth a look.

| Code | Level | Meaning |
|---|---|---|
| `duplicate_table`, `duplicate_column`, `duplicate_entity`, `duplicate_metric`, `duplicate_relation` | error | Two objects with the same identity (case-insensitive for tables and columns). |
| `unknown_table`, `unknown_column` | error | An entity, relation or metric names a table or column the ontology does not describe. |
| `column_count` | error | The two sides of a relation name a different number of columns. |
| `unsafe_sql` | error | A metric's query fails the read-only rules. |
| `published_on_unpublished` | warning | A published object rests on one that is not. |
| `percent_unit`, `percent_target` | warning | A percent column or target that is not a fraction. |
| `table_not_in_sql` | warning | A metric lists a table its query does not read. |
| `join_fanout` | warning | A metric aggregates a column of the "one" side of a relation (SUM, AVG, COUNT without DISTINCT) in a query block that also reads the "many" side, so each row is counted once per matching row. Aggregate each table in its own subquery. `draft` drops such proposals. |
| `no_currency`, `no_definition` | warning | A currency metric without a currency; a published metric without a definition. |
| `missing_language`, `undeclared_language` | warning | Published text missing one of the manifest's languages; text in a language the manifest does not declare. |
| `family_shape` | warning | Members of a family no longer have the same columns. |

### Checks against the data

`openmeaning check`. A failure on a published object is an error; on a draft it is a warning (an error with
`--strict`). Deprecated objects are skipped.

| Code | The claim that failed |
|---|---|
| `missing_table`, `missing_column` | The described table or column exists. |
| `key_not_unique` | An entity's key is unique and never null. |
| `join_broken` | At least 95% of a relation's non-null `from` values (up to 20,000 distinct values sampled) are found on the `to` side, and the `to` side is unique. |
| `metric_failed`, `metric_no_value`, `percent_not_fraction` | A metric's query runs and returns one row with a numeric `value`; a percent is between -1 and 1. |
| `new_column` (warning) | The database has columns the file does not describe yet. |
| `cardinality_changed`, `value_moved` (warnings) | The data now says another cardinality; a metric moved by more than half since its last evidence. |

### Read-only SQL

Every query a conforming tool runs, metric or probe, passes this guard first, and is then run on a read-only
connection as a second line:

- One statement, starting with `SELECT` or `WITH`. A trailing `;` is allowed.
- None of the words `INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER`, `CREATE`, `TRUNCATE`, `MERGE`, `UPSERT`, `GRANT`,
  `REVOKE`, `ATTACH`, `DETACH`, `PRAGMA`, `VACUUM`, `REINDEX`, `EXEC`, `EXECUTE`, `INTO`, or `REPLACE` other than as a
  function call.
- No function that reads files, reaches the network, sleeps or reads settings (`read_csv`, `pg_read_file`,
  `pg_sleep`, `dblink`, `load_extension`, `current_setting` and the rest of the list in
  [`sqlGuard.ts`](packages/core/src/sqlGuard.ts)), and no quoted name that looks like a file or a path.
- No syntax whose extent differs between databases: dollar-quoted strings, `E'…'` and `U&'…'` literals, nested
  comments. The query must pass however a database reads strings and comments.

## Interchange: Apache Ossie

`openmeaning export --format ossie` writes an Apache Ossie (incubating) semantic-model document (version
`0.3.0.dev0`), so any tool that reads Ossie can use the ontology:

| OpenMeaning | Ossie |
|---|---|
| table, columns | dataset (`source.kind: table`), fields; descriptions in one chosen language (`--lang`) |
| entity | the dataset's `primary_key`, label and aliases in `ai_context.synonyms` |
| relation | relationship with cardinality |
| simple metric (`SELECT <expr> AS value FROM <table>`) | dataset metric with the expression |
| any other metric | model metric with the whole query under `nonportable_dialects` for the ontology's dialect |
| everything | the whole ontology under `nonportable_extensions`, vendor `OPENMEANING` |

Reading that file back gives the original ontology exactly. Reading an Ossie document from another tool gives drafts
(`source: imported`) for a person to review and `check`: datasets on tables, plain-column fields, dataset metrics, and
model metrics that carry a whole read-only query for the dialect being imported into. Computed fields and query
sources are reported and skipped.

## Versioning

The manifest's `spec` names the format version. Additions that old readers can ignore (a new optional key, a new
`extensions` vendor) keep `openmeaning/1`. Anything that changes the meaning of an existing file is
`openmeaning/2`, with a converter.
