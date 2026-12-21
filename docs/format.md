# Format reference

The practical guide to the YAML. [SPEC.md](../SPEC.md) is the normative text and [spec/schema](../spec/schema) holds
the JSON Schemas (point your editor at them for completion). This page is what you need to write a good one.

## Folder

```
ontology/
  openmeaning.yaml     manifest (the only required file)
  tables/<table>.yaml  one per table or view
  entities/<id>.yaml   one per business object
  metrics/<id>.yaml    one per governed figure
  relations.yaml       all joins, under `relations:`
  objects/<id>.yaml    one per object type read from a named source (compiled by `openmeaning release`)
  documents/<id>.yaml  one per document type: its metadata and what may be extracted from it
```

The `name` or `id` inside a file identifies the object; file names do not matter. Unknown keys are errors, so a typo
(`descripton`) fails `validate` instead of being ignored.

## The pieces at a glance

| File | Required keys | Optional keys worth knowing |
|---|---|---|
| manifest | `spec: openmeaning/1`, `name` | `languages` (first = default), `dialect`, `description` |
| table | `name` | `description`, `grain`, `columns`, `family`, `status` |
| column | `name` | `type`, `meaning`, `unit`, `format`, `values`, `time`, `sensitivity` |
| entity | `id`, `table`, `key` | `label`, `description`, `aliases`, `labelColumn` |
| relation | `from`, `to` (each `{table, columns}`) | `cardinality`, `label`, `status` |
| object | `id`, `label`, `source`, `table`, `key`, `properties` | `links`, `actions`, `storage`, `freshnessSeconds`, `aliases` |
| metric | `id`, `sql`, `tables` | `label`, `definition`, `unit`, `currency`, `aliases`, `excludes`, `scope`, `target`, `direction` |

**Text** is a string or a per-language map: `{ en: Revenue, th: รายได้ }`. Quote a value that contains a comma or a
colon: `{ en: "Revenue, VAT included" }` (an unquoted comma ends the flow map and the file fails to parse).
**Status** is `draft` (proposed), `published` (a person vouches for it) or `deprecated`. Agents get `published` only.

## What to write down (this is the part that fixes agents)

| Write down | Where | Example from the quickstart |
|---|---|---|
| The **unit** of every number | column `unit` and `meaning` | `amount`: "in satang, divide by 100 for baht" |
| What each **code** means | column `values` | `status`: `"1"` Issued, not yet paid; `"9"` Cancelled; never revenue |
| What one **row** is | table `grain` | "one product on one invoice" |
| Which **join** is the right one | `relations.yaml` | `invoice_lines.invoice_no -> invoices.invoice_no`, `many_to_one` |
| The **reviewed SQL** for a figure | `metrics/<id>.yaml` | `hardware_revenue_thb` sums `line_amount`, not `invoices.amount` |
| What a metric is **not** | metric `excludes` | `revenue` excludes "paid", "outstanding" so those questions route elsewhere |
| Other **names** people use | `aliases` | revenue: sales, turnover, income |

## Metrics

```yaml
id: collected_thb
label: { en: Cash collected }
definition: { en: Total of invoices customers have paid, in baht. }
aliases: { en: [paid, collections, received] }
unit: currency            # currency | percent | count | days | number
currency: THB
sql: SELECT SUM(amount) / 100.0 AS value FROM invoices WHERE status = 2
tables: [invoices]        # every table the query reads
direction: higher
status: published
```

The query contract: one read-only statement (`SELECT` or `WITH`) that returns **exactly one row with a numeric column
named `value`**; no parameters, `LIMIT` or `ORDER BY`. A `percent` is a fraction (0.744 = 74.4%). A figure per month
or per segment is a separate metric. Metrics are checked for **join fan-out**: aggregating a column of the "one"
side of a relation in a query that also reads the "many" side is a `join_fanout` warning (aggregate each table in its
own subquery, or aggregate the "many" side's own column).

## Relations

```yaml
relations:
  - from: { table: invoice_lines, columns: [invoice_no] }
    to: { table: invoices, columns: [invoice_no] }
    cardinality: many_to_one     # many_to_one (default) | one_to_one | one_to_many
    status: published
```

`check` requires at least 95% of the `from` values to be found on the `to` side and the `to` side to be unique.
Many-to-many is not a relation: describe the bridge table and its two relations. `find_join_path` follows these.

## Objects and sources

Entities describe one database. **Object types** describe business objects a runtime reads live, possibly from
several sources: invoices in the ERP, customers in the CRM, linked by a customer code. Declare the sources by name in
the manifest (`sources: { erp: { dialect: postgres, connection: erp-finance } }`: a registration name, never a
URL or password), then one file per object type. Each property reads a `column`, is `money` (amount plus currency,
never a float) or is `fact: true` (known only from reviewed facts). Links `match` a property on each side, go `via`
a link table, or exist only as facts (`viaFacts: true`). See [SPEC.md](../SPEC.md#object-type-objectsidyaml) and
[examples/finance-pilot](../examples/finance-pilot).

**Document types** describe documents in a documents source (`kind: documents`): which metadata fields a runtime may
read, and which fact properties and `viaFacts` links a model or a person may propose from the content, with a hint in
each language. See [SPEC.md](../SPEC.md#document-type-documentsidyaml).

`openmeaning release` compiles them into one hashed JSON document for a runtime such as PureMeaning.

## Multiple languages

Any text can carry several languages (`{ en: ..., th: ... }`); list them in the manifest's `languages`. A published
object missing one of the declared languages is a `missing_language` warning. Thai needs no word spaces:
`check_answerable` matches Thai phrases inside a question without them. See `examples/thai-budget`.

## Table families

Tables that differ only by period (`budget_requests`, `budget_requests_fy2568`) are one family:
`family: { id: budget_requests, period: current }`. Tools detect `_fyNNNN`, `_YYYY`, `_YYYY_MM`, `_YYYYqN` and
archive suffixes, so an agent reads them as one series.

## Evidence

`evidence:` blocks record the last check (row counts, match rate, metric value). Tools write them
(`check --update-evidence`); you do not. They are a record, not a promise: `check` re-proves everything each run.

## Compatibility

`spec: openmeaning/1`. Optional additions keep `/1`; anything that changes the meaning of an existing file is `/2` with
a converter. A private runtime loads compiled releases of this format, so a file valid today stays valid.
