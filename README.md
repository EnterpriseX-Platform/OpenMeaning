# OpenMeaning

**Agents guess joins and misread columns. OpenMeaning writes down what your data means, proves it on the data, and
serves it to the agent safely.**

An agent that sees only your schema has to guess what `amount` is measured in, whether `status = 1` means paid, and
which join is safe. It guesses, and the answer looks fine. On the bundled sample database, three ordinary questions
come back **110x too high, 3.6x too high and 76% too low** from the schema alone ([reproduce it in a minute](docs/before-after.md)).

## The 30-second pitch

1. **Write meaning down** as YAML next to your migrations: what columns hold (units, codes), how tables join, and the
   reviewed SQL for the figures people ask about. Thai, English or any mix.
2. **Prove it on the data.** `openmeaning check` runs every claim against the real database in CI, so the description
   cannot quietly go stale. A migration that renames a column, or a load that runs twice, fails the build.
3. **Serve it to agents** over MCP. The agent calls a reviewed metric instead of inventing SQL, joins tables the checked
   way, and says "the data can't answer that" when nothing covers a question. Every query is read-only.

No server to run, no account, Apache-2.0. Plain files in git: a review is a pull request.

## Quickstart (5 minutes, no model, no API key, no database server)

Node 20 or later. On Windows with Node 20, SQLite needs a C++ toolchain; use Node 22.13+ and it works out of the box
(see [Requirements](#requirements)).

```bash
git clone https://github.com/EnterpriseX-Platform/OpenMeaning && cd OpenMeaning
npm install
npm run quickstart
```

`npm run quickstart` builds the tools, creates a fictional sales database (`examples/quickstart/sales.db`, SQLite),
validates the ontology that describes it, checks it against the data, and runs the before/after demo. The same steps one at a time:

```bash
node examples/quickstart/make-db.mjs                                   # the sample database
npm run om -- validate examples/quickstart/ontology                    # offline checks
npm run om -- check examples/quickstart/ontology --db examples/quickstart/sales.db
```

```
✓ entities/invoice  key invoice_no unique over 640 rows
✓ relations/invoice_lines(invoice_no)->invoices(invoice_no)  100% of 1765 values match
✓ metrics/revenue_thb  value 68666054
...
15 passed, 0 errors, 0 warnings.
```

Now see why it matters, then break it:

```bash
npm run demo                                                           # the same 3 questions, with and without OpenMeaning
node examples/quickstart/drift.mjs duplicate                           # simulate "the November load ran twice"
npm run om -- check examples/quickstart/ontology --db examples/quickstart/sales-drifted.db   # fails, exit 1
```

Then give it to an agent. `node examples/quickstart/mcp-config.mjs` prints a config with absolute paths for your
machine; paste it into Claude Desktop or Cursor ([how](docs/before-after.md#run-it-through-the-mcp-server)).

**On your own database**, with no model at all:

```bash
npm run om -- draft ontology --db postgres://readonly@host/db --offline   # tables, keys, joins found on the data
npm run om -- validate ontology
npm run om -- check ontology --db postgres://readonly@host/db
npm run om -- mcp ontology --db postgres://readonly@host/db
```

`--offline` writes a structural skeleton as drafts. Add `--model` (below) for descriptions, code meanings and
proposed metrics. Either way, a person edits it and sets `status: published` on what they vouch for; agents are
served published definitions only. (Once the packages are on npm, `npx @open-meaning/cli ...` replaces `npm run om --`.)

## What you get

- **`check` proves the model on real data.** Keys are unique, joins really meet (95%+ of values found, one side
  unique), every metric runs and returns one number, described columns still exist. Published failures exit 1;
  drafts warn. It also catches things that no metric notices, like a duplicated load.
- **`draft` with any OpenAI-compatible or local model.** OpenAI, Moonshot Kimi, a Qwen on vLLM, Ollama or LM Studio.
  A model proposes, code decides: a key kept only if unique, a join only if values meet, a code label only if the
  code occurs, a metric only if it returns one number **and does not double-count through a join**. Or `--offline`
  for no model. Columns that look personal (email, phone, national ID, salary, Thai forms) never have values sent;
  `--samples 0` sends no values at all; no rows are ever sent.
- **MCP server, 8 tools**: `ontology_overview`, `check_answerable`, `search_terms`, `get_metric`, `get_entity`,
  `get_table`, `find_join_path`, `run_metric`. Works with Claude Desktop, Cursor, Claude Code or any MCP client.
- **SQL guard.** Every query, metric or probe, passes a token-level guard (one `SELECT`/`WITH`; no writes, file reads,
  `pg_sleep`, `dblink`, `read_csv`, ...) and then runs on a read-only connection. Connect as a read-only database user anyway.
- **Thai and English labels** on everything; questions in Thai match without word spaces. See [below](#thai-and-multi-language).
- **PostgreSQL, SQLite and DuckDB** sources.
- **Object types and releases.** `objects/` describes business objects across several named sources (an invoice in
  the ERP, its customer in the CRM); `openmeaning release` compiles them into one hashed JSON document a runtime such
  as PureMeaning loads. See [examples/finance-pilot](examples/finance-pilot).
- **Ossie import/export.** `export --format ossie` for other tools that read Apache Ossie; imports arrive as drafts to `check`.
- **Library.** `@open-meaning/core` is pure (zod only; no database, model or file system) so it runs in a browser,
  server or edge function; `@open-meaning/cli` adds adapters, files, draft, check and MCP.

### The format in one screen

```yaml
# metrics/hardware_revenue_thb.yaml
id: hardware_revenue_thb
label: { en: Hardware revenue }
definition: { en: "Revenue from Hardware products, in baht: the lines of Hardware products on invoices that were not cancelled." }
unit: currency
currency: THB
sql: >-
  SELECT SUM(l.line_amount) / 100.0 AS value
  FROM invoice_lines l
  JOIN invoices i ON i.invoice_no = l.invoice_no
  JOIN products p ON p.sku = l.sku
  WHERE i.status <> 9 AND p.category = 'Hardware'
tables: [invoice_lines, invoices, products]
status: published
```

```yaml
# tables/invoices.yaml (excerpt)
  - name: status
    type: integer
    meaning: { en: "Where the invoice stands. 1 does not mean done: it is issued and still unpaid." }
    values: { "1": { en: Issued, not yet paid }, "2": { en: Paid }, "9": { en: Cancelled; never revenue } }
```

Reference: [docs/format.md](docs/format.md) (practical), [SPEC.md](SPEC.md) (normative), JSON Schemas in [spec/schema](spec/schema).

### Draft with a model

```bash
export OPENMEANING_BASE_URL=https://api.openai.com/v1      # any OpenAI-compatible host, or http://localhost:11434/v1
export OPENMEANING_API_KEY=...
npm run om -- draft ontology --db "$OPENMEANING_DB" --model <model> --languages en,th --tables 'sales_*'
```

One model call per table plus two (joins and metrics). Flags and the exact data sent: [docs/cli.md](docs/cli.md).

## Compared with dbt semantic layer, Cube and LookML

These tools are mature and much bigger than this one. They solve a related but different problem; the honest
comparison is "what are you trying to do".

| | OpenMeaning | dbt Semantic Layer (MetricFlow) | Cube | LookML (Looker) |
|---|---|---|---|---|
| **Main job** | Tell an AI agent what existing tables mean, and prove it | Define metrics once for BI and apps, on a dbt project | Semantic layer and API serving with caching and pre-aggregations | Model for the Looker BI tool |
| **Needs a build step or server** | No: YAML + CLI, MCP over stdio | dbt project; serving through dbt Cloud | Cube server | Looker |
| **Proves the model on the data** | Yes: `check` in CI | Via dbt tests you write | Not a built-in check against your data, as far as the docs show | Via Looker content validation |
| **Works on a database you did not model** | Yes: `draft` from the schema and data | Needs dbt models | Needs a Cube schema | Needs LookML |
| **Agent-facing** | MCP tools incl. `check_answerable`, read-only SQL guard | SQL/GraphQL/JDBC APIs; AI integrations vary by edition | REST/GraphQL/SQL APIs; AI integrations vary by edition | Looker's own AI features; MCP access varies by edition |
| **Metric computation engine** | You write the SQL; no query generation from dimensions | Generates SQL from dimensions and measures | Generates SQL, caches, access control | Generates SQL |
| **Multi-tenant access control, caching, BI integrations** | **No** | Yes (with dbt Cloud) | **Yes** | **Yes** |
| **Open source** | Apache-2.0 | MetricFlow open source; hosted serving is dbt Cloud | Open-source core | Proprietary |

**Choose them** if you need governed metrics sliced by arbitrary dimensions, a production API with caching and row-level
security, or BI dashboards on top. **Choose OpenMeaning** if your problem is an agent writing wrong SQL against tables
that nobody modelled, and you want a reviewed, tested, read-only description you can ship in a day. They compose:
`export --format ossie` is there to move definitions between tools. This comparison is from public documentation
and may be out of date; check each project's docs.

What OpenMeaning will not do for you: it does not generate SQL from a metric request (each metric is one SQL query a
person reviewed), it has no caching, and it has no user/permission model: access control is your database's.

## Thai and multi-language

Every label, definition, alias and code meaning can carry several languages: `{ en: Approval rate, th: อัตราการอนุมัติ }`.
Questions are matched in any of them, and Thai needs no spaces between words. [`examples/thai-budget`](examples/thai-budget)
is a reviewed English and Thai ontology for a fictional government budget database, including Thai fiscal years (Buddhist
Era, October to September) and a table family of periods:

```bash
npm run example
npm run om -- check examples/thai-budget/ontology --db examples/thai-budget/budget.db
```

## Requirements

- **Node 20+.** SQLite uses `better-sqlite3` when installed and otherwise Node's built-in `node:sqlite` (Node **22.13+**,
  no install). On Windows with Node 20, `better-sqlite3` has no prebuilt binary and needs a C++ build toolchain, so
  use Node 22.13+ there. DuckDB uses `@duckdb/node-api` (prebuilt binaries, installed as an optional dependency).
- PostgreSQL needs nothing extra.

## Limits (v0.1)

- **Not on npm yet.** For now, clone and `npm run om --`.
- Sources: PostgreSQL, SQLite, DuckDB. MySQL, Snowflake and BigQuery are not supported yet (the format and the SQL
  guard already know their dialects).
- **`check` reads one database.** Object types can span several sources, but `check` does not prove their keys and
  links on the data yet; `validate` checks their references.
- MCP over stdio only. No review UI: the review is your pull request. No query generation (see above).
- Young project: expect rough edges, and the format is `openmeaning/1`; changes that alter meaning will get `/2` with a converter.

## Documentation

- [Before and after](docs/before-after.md): the demo, MCP config for Claude Desktop and Cursor, `check` catching drift
- [Format reference](docs/format.md), [SPEC.md](SPEC.md)
- [CLI reference](docs/cli.md)
- [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md) (report vulnerabilities privately, not in a public issue)

Apache-2.0. Made by the team behind [Curf](https://github.com/CurfAI).
