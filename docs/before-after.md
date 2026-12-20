# Before and after: an agent on a database, with and without OpenMeaning

An AI agent that sees only your schema has to guess three things: **what the numbers are measured in**, **what a
status code means**, and **which joins are safe**. Guesses look fine in the answer ("revenue: 7,610,310,200") and are
wrong by a factor you cannot see. This page reproduces three of them on a bundled sample database, shows the same
questions answered through OpenMeaning, and shows `check` catching the database drifting away from what was written down.

Everything here is reproducible in a minute, offline, with no model and no API key:

```powershell
npm install
npm run build
node examples/quickstart/make-db.mjs        # examples/quickstart/sales.db, fictional, seeded: same file every time
npm run demo                                # the before/after run below
```

## The sample database

A fictional Thai IT reseller: `customers`, `products`, `invoices` (640) and `invoice_lines` (1,765). Three traps,
each one a thing real databases do:

| Trap | In the schema | What it really is |
|---|---|---|
| **Units** | `invoices.amount INTEGER` | Satang. 100 satang = 1 baht. |
| **Codes** | `invoices.status INTEGER` | `1` = issued, **not yet paid**. `2` = paid. `9` = cancelled, never revenue. |
| **Fan-out** | `invoices` 1 → many `invoice_lines` | Join them and `SUM(invoices.amount)` counts each invoice once per line. |

## The questions

The "before" queries are the ones an agent writes from the schema alone. They are fixed in
[`examples/quickstart/before-after.mjs`](../examples/quickstart/before-after.mjs) so the run is reproducible; they are
the classic mistakes, not the output of one particular model. (To watch a live agent make them, give it `sales.db` as a
plain SQLite database first, then swap in the MCP server below.)

| Question | Schema only | With OpenMeaning | Off by |
|---|---:|---:|---|
| What was our revenue this year? | 7,610,310,200 | **68,666,054** | 110.8x too high |
| How much hardware revenue did we make? | 125,038,296 | **34,545,501** | 3.6x too high |
| How much have customers paid us? | 13,430,943 | **55,235,111** | 76% too low |

### 1. Revenue: units and cancelled invoices

```sql
-- schema only
SELECT SUM(amount) AS revenue FROM invoices          -- 7,610,310,200 "baht"
```

Satang read as baht (100x), and the 65 cancelled invoices counted. With OpenMeaning the agent calls
`check_answerable`, which names the governed metric `revenue_thb`, then `run_metric`:

```sql
SELECT SUM(amount) / 100.0 AS value FROM invoices WHERE status <> 9     -- 68,666,054 THB
```

### 2. Hardware revenue: the fan-out join

```sql
-- schema only
SELECT SUM(i.amount) / 100.0 AS revenue
FROM invoices i
JOIN invoice_lines l ON l.invoice_no = i.invoice_no
JOIN products p ON p.sku = l.sku
WHERE p.category = 'Hardware'                        -- 125,038,296
```

Each invoice total is added once for every Hardware line on it, and the total includes the invoice's non-Hardware
lines. Nothing errors; the number is just 3.6 times too big. OpenMeaning catches this class of mistake in two places:

* `openmeaning validate` raises `join_fanout` on any metric that does this, and `draft` drops such proposals.
* The governed metric `hardware_revenue_thb` sums `invoice_lines.line_amount` instead, excluding cancelled invoices.

### 3. Paid: an ambiguous code

```sql
-- schema only
SELECT SUM(amount) / 100.0 FROM invoices WHERE status = 1       -- 13,430,943
```

`1` looks like "done". It is "issued, not yet paid", so this is the *outstanding* figure, 24% of the real one. The
ontology says it where the agent reads it:

```yaml
- name: status
  meaning: { en: "Where the invoice stands. 1 does not mean done: it is issued and still unpaid. ..." }
  values:
    "1": { en: Issued, not yet paid }
    "2": { en: Paid }
    "9": { en: Cancelled; never revenue }
```

## Run it through the MCP server

`npm run demo` starts `openmeaning mcp` over stdio, connects a real MCP client and makes exactly the calls an agent
makes: `check_answerable` → `get_metric` → `run_metric`. Its output ends with the table above. The numbers in this page
are the numbers it prints.

To use the server from an agent:

```powershell
node examples/quickstart/mcp-config.mjs     # prints the config below, with absolute paths for your machine
```

### Claude Desktop

Add the printed `mcpServers` entry to `claude_desktop_config.json`
(Windows: `%APPDATA%\Claude\claude_desktop_config.json`; macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`),
then restart Claude Desktop:

```json
{
  "mcpServers": {
    "openmeaning-sales": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": [
        "C:\\path\\to\\OpenMeaning\\packages\\cli\\dist\\index.js",
        "mcp",
        "C:\\path\\to\\OpenMeaning\\examples\\quickstart\\ontology",
        "--db",
        "C:\\path\\to\\OpenMeaning\\examples\\quickstart\\sales.db"
      ]
    }
  }
}
```

### Cursor

Put the same block in `.cursor/mcp.json` (one project) or `~/.cursor/mcp.json` (all projects). Cursor reads the same
`mcpServers` shape.

### Once the packages are on npm

`node examples/quickstart/mcp-config.mjs --npx` prints the `npx` form:

```json
{ "mcpServers": { "openmeaning-sales": { "command": "npx", "args": ["-y", "@open-meaning/cli", "mcp", "/path/to/ontology", "--db", "/path/to/sales.db"] } } }
```

### Then ask

> *What was our revenue this year, and how much of it have customers actually paid?*

The agent should call `ontology_overview`, then `check_answerable`, and answer with 68,666,054 THB revenue and
55,235,111 THB collected, citing the metric definitions. Ask it something the ontology does not cover ("what is our
churn rate?") and `check_answerable` returns `answerable: no`, so it should say so instead of inventing a query.

## `check` catches drift

The ontology is a claim about the database. `openmeaning check` re-proves every claim, so a migration or a bad load
that changes the meaning of the data fails in CI instead of quietly changing the answers.

```powershell
node examples/quickstart/drift.mjs duplicate    # sales-drifted.db: the November load ran twice
npm run om -- check examples/quickstart/ontology --db examples/quickstart/sales-drifted.db
```

```
✓ metrics/revenue_thb  value 73382939
✗ error    entities/invoice  key invoice_no: 58 rows share a key value with another row  [key_not_unique]
✗ error    relations/invoice_lines(invoice_no)->invoices(invoice_no)  neither side is unique: ...  [join_broken]
13 passed, 2 errors, 0 warnings.
```

Note what happened: **every metric still "passes" and returns a plausible, wrong, 7% higher number.** Only the claims
about the *structure* ("an invoice number identifies one invoice") notice. Exit code 1 fails the build.

```powershell
node examples/quickstart/drift.mjs rename       # a migration renamed invoices.amount to amount_satang
npm run om -- check examples/quickstart/ontology --db examples/quickstart/sales-drifted.db
```

```
✗ error    tables/invoices  columns not in the database: amount  [missing_column]
✗ error    metrics/revenue_thb  no such column: amount  [metric_failed]
```

Both runs write to a copy; `sales.db` is untouched.

## What this does not show

* The "before" queries are chosen, not sampled from a model. A strong model with good prompting will avoid some of
  them some of the time; the point is that nothing in the schema stops it, and nothing tells you when it didn't.
* The ontology here was written by hand, as you would review one. `draft` can write a first version from the schema
  and data, but it is a draft until a person publishes it; units and code meanings that the data does not reveal
  (satang, "1 = unpaid") are exactly what a human has to confirm.
