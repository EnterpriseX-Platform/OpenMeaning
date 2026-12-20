# OpenMeaning

**What your data means, checked against the data.**

OpenMeaning is an open format and a small set of tools for describing what the tables, columns, keys, joins and
figures of a SQL database mean, in YAML files you review in git, and proving every claim against the database
before anyone relies on it.

- **Draft it with any model.** `openmeaning draft` profiles your database and asks any OpenAI-compatible model
  (OpenAI, Moonshot Kimi, a Qwen you host yourself) to describe it. Code keeps only what the data supports: a key
  that is unique, a join whose values meet, a code that occurs, a metric whose query returns one number.
- **Review it like code.** One object per YAML file. A tool's proposal is a `draft` until a person sets it to
  `published`. Your review is a pull request; history is `git log`.
- **Test it like code.** `openmeaning check` proves every published claim against the database in CI and fails
  when the data drifts away from what the ontology says.
- **Give it to agents.** `openmeaning mcp` serves published definitions to Claude, ChatGPT or your own agent, so
  it uses the reviewed SQL for "approval rate" instead of inventing one, joins tables the checked way, and says
  "the data can't answer that" when nothing covers a question.
- **Read-only by construction.** Every query passes a token-level guard and runs on a read-only connection.
- **Many languages.** Every label and description can carry several languages. Thai works out of the box,
  including questions without spaces between words.

Apache-2.0. Made by the team behind [Curf](https://github.com/CurfAI).

## Five minutes, no model needed

```bash
git clone https://github.com/EnterpriseX-Platform/OpenMeaning && cd OpenMeaning
npm install && npm run build
npm run example          # builds examples/thai-budget/budget.db: a FICTIONAL Thai government budget database

npx openmeaning check examples/thai-budget/ontology --db examples/thai-budget/budget.db
```

```
✓ entities/agency  key agency_code unique over 24 rows
✓ relations/disbursements(request_id)->budget_requests(request_id)  100% of 1102 values match
✓ metrics/approval_rate  value 0.8362839797928981
...
17 passed, 0 errors, 0 warnings.
```

Change `SUM(approved_thb) * 1.0` to `100.0 * SUM(approved_thb)` in
`examples/thai-budget/ontology/metrics/approval_rate.yaml` and run it again: the published metric now fails, because
a percent must be a fraction.

## Use cases

1. **A tested data dictionary.** The meaning of each table and column lives next to your schema migrations and is
   checked in CI, so it cannot quietly go stale.
2. **Grounding for AI agents.** Before an agent writes SQL, it asks the MCP server which governed metric answers the
   question, what the columns mean and how the tables join, and declines when nothing covers it.
3. **One definition of each KPI.** "Approval rate" is one reviewed query with a definition, scope, unit and target,
   in every language your people read, instead of five spreadsheets that disagree.
4. **Faster onboarding to an unfamiliar database.** Draft a first description of a legacy or vendor database in
   minutes, then let the people who know it correct the drafts.
5. **Moving semantic layers between tools.** Export to Apache Ossie for any tool that reads it, and import Ossie
   documents as drafts to check against your data.

## The format

```
ontology/
  openmeaning.yaml        name, languages, SQL dialect
  tables/<table>.yaml       what a table and its columns mean
  entities/<id>.yaml        business objects: the table and the key
  metrics/<id>.yaml         governed figures: definition and read-only SQL
  relations.yaml            how tables join
```

```yaml
# metrics/approval_rate.yaml
id: approval_rate
label: { en: Approval rate, th: อัตราการอนุมัติ }
definition:
  en: Share of the requested amount that was approved, over requests already decided.
  th: สัดส่วนวงเงินที่อนุมัติต่อวงเงินที่ขอ เฉพาะคำขอที่พิจารณาแล้ว
unit: percent
sql: >-
  SELECT SUM(approved_thb) * 1.0 / NULLIF(SUM(requested_thb), 0) AS value
  FROM budget_requests WHERE status <> 'pending'
tables: [budget_requests]
status: published
```

The full format is in [SPEC.md](SPEC.md), with JSON Schemas for editors in [spec/schema](spec/schema).

## The command line

```bash
npm install -g @openmeaning/cli better-sqlite3   # better-sqlite3 only for SQLite files
```

| Command | What it does |
|---|---|
| `openmeaning init [dir] --name n --languages en,th --dialect postgres` | Start an ontology folder. |
| `openmeaning draft [dir] --db <url> --model <name>` | Draft from a database; every proposal is checked on the data and written as a draft. Never overwrites a file. |
| `openmeaning check [dir] --db <url> [--strict] [--update-evidence]` | Prove the ontology against the database. Exit 1 when a published claim fails. |
| `openmeaning validate [dir]` | Offline checks: references, read-only SQL, languages. |
| `openmeaning export [dir] --format json\|ossie` | One JSON document, or Apache Ossie YAML. |
| `openmeaning import <file> [dir] --format json\|ossie` | Turn an exported JSON document back into a folder, or bring an Ossie document in as drafts (`--dialect postgres`). Files that exist are kept. |
| `openmeaning mcp [dir] [--db <url>] [--include-drafts]` | Serve it to agents over MCP (stdio). |

`--db` takes `postgres://…` or a SQLite file. Set `OPENMEANING_DB` instead to keep a password out of your shell
history. **Connect as a database user that can only read**: the tools also check and run every query read-only, but
the database's own permissions are the first line.

### Drafting with a model

```bash
export OPENMEANING_BASE_URL=https://api.openai.com/v1      # any OpenAI-compatible host
export OPENMEANING_API_KEY=...
openmeaning draft ontology --db "$OPENMEANING_DB" --model <model> --languages en,th --tables 'sales_*'
```

For a model you host yourself (vLLM, Ollama, LM Studio), point `--base-url` at it; add `--no-thinking` for a
thinking model such as Qwen to answer short JSON without thinking first.

**What the model sees**: table and column names and types, row and distinct counts, each column's minimum and
maximum, and the most common values of low-cardinality columns (the codes it is asked to explain). Columns whose
names suggest personal or secret data (email, phone, address, national ID, salary, and their Thai forms) never have
values sent. `--samples 0` sends no values at all. No rows are sent. A draft makes one model call per table plus two (joins and metrics), and one more for any answer that needs repairing.

### Serving agents over MCP

Claude Desktop, Claude Code and other MCP clients:

```json
{
  "mcpServers": {
    "budget-ontology": {
      "command": "npx",
      "args": ["-y", "@openmeaning/cli", "mcp", "/path/to/ontology", "--db", "/path/to/budget.db"]
    }
  }
}
```

| Tool | For |
|---|---|
| `ontology_overview` | What the data is about: entities, metrics, tables. |
| `check_answerable` | Which governed metrics, entities, tables and columns a question names, in any language; `yes`, `partly` or `no`. |
| `search_terms` | Find anything by a word or phrase. |
| `get_metric` / `get_entity` / `get_table` | The full definition, with joins and the metrics that read a table. |
| `find_join_path` | The checked chain of joins between two tables, and its `JOIN` clause. |
| `run_metric` | With `--db`: compute a governed metric, read-only. |

Only published definitions are served unless you pass `--include-drafts`. The server re-reads the folder as files
change.

## As a library

```ts
import { parseOntology, validateOntology, coverage, findJoinPath, assertReadOnlySql, toOssie } from "@openmeaning/core";
import { loadOntology, openDb, checkOntology } from "@openmeaning/cli";
```

`@openmeaning/core` is pure (no database, model or file system; one dependency, zod) so it runs in a browser, a
server or an edge function. `@openmeaning/cli` adds the database adapters, the files, drafting, checks and MCP.

## v0.1 limits

- Databases: PostgreSQL and SQLite. MySQL, DuckDB, Snowflake and BigQuery are next; the format and the SQL guard
  already know their dialects.
- MCP over stdio only.
- No review UI: the review is your pull request.
- On Node 20, `better-sqlite3` has no prebuilt binary for Windows and needs a C++ build toolchain; Node 22 or later
  installs it without one.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). Please report vulnerabilities privately as described in
[SECURITY.md](SECURITY.md), not in a public issue.
