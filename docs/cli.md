# CLI reference

From a clone, before the packages are on npm:

```powershell
npm install; npm run build
npm run om -- <command> ...        # = node packages/cli/dist/index.js <command> ...
```

After `npm install -g @open-meaning/cli` it is just `openmeaning <command>`. In the examples below, `openmeaning`
stands for either.

Exit codes: **0** fine, **1** the ontology has errors (`validate`, `check`), **2** the command could not run (bad
flag, no database, unreachable model).

`[dir]` is the ontology folder, default `./ontology`.

## `init [dir]`

`--name <n>` `--languages en,th` `--dialect postgres|mysql|sqlite|duckdb|snowflake|bigquery|other`.
Writes `openmeaning.yaml` only; never overwrites one.

## `draft [dir] --db <target>`

Profiles the database and writes a **draft** ontology. Every proposal is checked on the data before it is kept: a key
must be unique, a join's values must meet, a code must occur, a metric must return one number and not fan out.
Nothing you wrote is overwritten.

| Flag | |
|---|---|
| `--offline` | No model, no key, nothing leaves your machine. Writes tables, entities (one per primary key) and the joins found from declared foreign keys and column names. A skeleton for you to fill in. |
| `--model <name>` | Any OpenAI-compatible model (or `OPENMEANING_MODEL`). |
| `--base-url <url>` | Default `https://api.openai.com/v1`; also `OPENMEANING_BASE_URL`. Key in `OPENMEANING_API_KEY`. Use it for OpenAI, Moonshot, or a local vLLM / Ollama / LM Studio. |
| `--no-thinking` | Ask a thinking model (Qwen) to answer without thinking first. |
| `--languages en,th` | Languages to write every text in. |
| `--tables a,b*` / `--exclude tmp_*` | Select tables (`*` matches anything). |
| `--schema s1,s2` | Postgres schemas. |
| `--samples <n>` | Common values shown per low-cardinality column (default 20; `0` sends no values). |
| `--metrics <n>` | Metrics to propose (default 10; `0` for none). |
| `--max-tables <n>` `--concurrency <n>` `--timeout <s>` `--max-tokens <n>` | Limits. |
| `--dry-run` / `--json` | Write nothing / machine-readable report. |

**What a model sees:** table and column names and types, counts, min/max, and the most common values of
low-cardinality columns. Columns whose names suggest personal data (email, phone, national ID, salary and Thai forms)
never have values sent. No rows are sent. For no values at all use `--samples 0`; for no model use `--offline`.

## `validate [dir]` `[--json]`

Offline: references resolve, metric SQL is read-only, languages are complete, no join fan-out. No database needed.

## `check [dir] --db <target>`

Proves every claim against the database. A failure on a **published** object is an error (exit 1); on a draft it is a
warning (an error with `--strict`). `--update-evidence` writes fresh evidence into the files, `--json` for CI,
`--schema`, `--timeout <s>` (default 30). Run it in CI after migrations.

## `release [dir] --version <n> [--out file] [--include-drafts]`

Compiles the published object and document types into one `openmeaning-release/0` JSON document
([schema](../spec/schema/release.json)): links in both directions, a name index in every language, and a SHA-256
content hash. Refuses a folder with `validate` errors, or a published object linking to one that is not published.
`--include-drafts` adds drafts for a preview, never for production. The same folder and version always give the same
hash.

```powershell
openmeaning release examples/finance-pilot/ontology --version 1 --out release.json
```

## `export [dir] --format json|ossie [--out file] [--lang en]` / `import <file> [dir] --format json|ossie [--dialect d]`

JSON is the whole ontology as one document and round-trips exactly. Ossie is Apache Ossie YAML for other tools;
importing Ossie produces **drafts** to review and `check`. Files that exist are kept.

## `mcp [dir] [--db <target>] [--include-drafts]`

Serves the ontology over MCP (stdio) to Claude Desktop, Cursor, Claude Code or your own agent. Published definitions
only unless `--include-drafts`. The folder is re-read as files change. With `--db`, `run_metric` is available.

| Tool | |
|---|---|
| `ontology_overview` | Entities, metrics and tables. Call first. |
| `check_answerable` | Which governed metrics, entities, tables and columns a question names, word by word (any word order, any of the ontology's languages); `yes` / `partly` / `no`. |
| `search_terms` | Find anything by word or phrase, in any language. |
| `get_metric` / `get_entity` / `get_table` | Full definitions, with joins and the metrics reading a table. |
| `find_join_path` | The checked chain of joins between two tables, and its `JOIN` clause. |
| `run_metric` | With `--db`: compute a governed metric, read-only. |

Setup for Claude Desktop and Cursor: [before-after.md](before-after.md#run-it-through-the-mcp-server).

## Databases (`--db` or `OPENMEANING_DB`)

| Target | Notes |
|---|---|
| `postgres://user:pw@host:5432/db` | Read-only transaction and statement timeout. Use a read-only database user. |
| `path/to/file.db` or `sqlite:path` | SQLite, opened read-only. Uses `better-sqlite3` if installed, else Node's built-in `node:sqlite` (Node 22.13+), so a fresh clone works on Windows with no C++ toolchain. Force one with `OPENMEANING_SQLITE_DRIVER=node` or `better-sqlite3`. |
| `path/to/file.duckdb` or `duckdb:path` | DuckDB file, opened `READ_ONLY`. Needs `npm install @duckdb/node-api` (prebuilt binaries; installed automatically as an optional dependency). |

Set `OPENMEANING_DB` instead of `--db` to keep a password out of shell history. Every query also passes a token-level
read-only guard (one `SELECT`/`WITH` statement; no writes, file reads, `pg_sleep`, `dblink`, `read_csv`, ...), then
runs on a read-only connection.
