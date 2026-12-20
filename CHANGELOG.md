# Changelog

## 0.1.0 (unreleased)

First release.

- The `openmeaning/1` format: manifest, tables, entities, relations, metrics, multilingual text, evidence,
  families. JSON Schemas in `spec/schema`.
- `@openmeaning/core` ships as ESM and CommonJS (`import` and `require` both work): schemas, validation, read-only SQL guard, probe queries and verdicts, table families, question
  coverage, join paths, a join fan-out rule for metric queries, Apache Ossie export and import, and `closeValues`
  (the stored values nearest to a text filter that matched nothing, for Thai and Chinese too).
- `@openmeaning/cli`: `init`, `draft` (any OpenAI-compatible model, every proposal checked on the data), `check`,
  `validate`, `export` and `import` (JSON or Ossie), and an MCP server over stdio. PostgreSQL and SQLite.
- A fictional Thai government budget example with a reviewed English and Thai ontology.
