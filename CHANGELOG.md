# Changelog

## 0.2.0 (2026-12-23)

- `wordCoverage()` in `@open-meaning/core`, and `check_answerable` now uses it: a question is matched to metrics,
  tables and columns word by word, not only as a whole phrase. A metric is found when the question holds its words in
  another order ("How much has been paid out as a share?" for the alias "paid out share"); question words ("how many",
  "กี่", "多少") never match; plurals stem alike; a fiscal year named on both sides must agree and a "not" must be on
  both or neither. A column or table is named when all the words of its name are in the question, and a table when its
  description or a reviewed column meaning shares two distinctive words (the Thai a table carries). `coverage()` is
  unchanged. `tokenize`, `nameScore` and `matchMetrics` are exported too.
- Object types (`objects/<id>.yaml`) and named `sources:` in the manifest: business objects read from one of several
  sources, with column, money and fact properties, sensitivity, authority, links (`match`, `via`, `viaFacts`,
  inverses) and modeled actions. `validate` checks every reference.
- `openmeaning release`: compiles the published object types into `openmeaning-release/0`, the JSON a runtime such
  as PureMeaning loads (links in both directions, a name index in every language, a SHA-256 content hash).
  `compileRelease`, `verifyRelease`, `releaseHash` and `canonicalJson` in `@open-meaning/core`. JSON Schemas
  `spec/schema/object.json` and `spec/schema/release.json`.
- Document types (`documents/<id>.yaml`): documents in a `kind: documents` source, their metadata, and what may be
  extracted from them (fact properties and `viaFacts` links, with hints and ranges). They compile to objects plus a
  `documents` list in the release; `spec/schema/document.json`.
- `examples/finance-pilot`: invoices in an ERP, customers in a CRM, contracts in a document store, and the release
  they compile to.

## 0.1.0 (2026-12-21)

First release.

- The `openmeaning/1` format: manifest, tables, entities, relations, metrics, multilingual text, evidence,
  families. JSON Schemas in `spec/schema`.
- `@open-meaning/core` ships as ESM and CommonJS (`import` and `require` both work): schemas, validation, read-only SQL guard, probe queries and verdicts, table families, question
  coverage, join paths, a join fan-out rule for metric queries, Apache Ossie export and import, and `closeValues`
  (the stored values nearest to a text filter that matched nothing, for Thai and Chinese too).
- `@open-meaning/cli`: `init`, `draft` (any OpenAI-compatible model, every proposal checked on the data), `check`,
  `validate`, `export` and `import` (JSON or Ossie), and an MCP server over stdio. PostgreSQL and SQLite.
- A fictional Thai government budget example with a reviewed English and Thai ontology.
- DuckDB as a source (`--db file.duckdb`), through the optional `@duckdb/node-api`.
- SQLite falls back to Node's built-in `node:sqlite` (Node 22.13+) when `better-sqlite3` is not installed, so a fresh
  clone works on Windows without a C++ toolchain. `OPENMEANING_SQLITE_DRIVER` chooses a driver.
- `openmeaning draft --offline`: tables, entities and joins from the catalog and the data, with no model or key.
- `examples/quickstart` (sample sales database with three traps, its ontology, a before/after demo, drift scripts),
  `npm run quickstart`, `npm run demo`, `npm run om`, and `docs/`.
