# Security

OpenMeaning runs queries on your databases and sends descriptions of them to a model you choose, so we take
reports seriously.

## Reporting a vulnerability

Please report privately through GitHub: **Security → Report a vulnerability** on
[EnterpriseX-Platform/OpenMeaning](https://github.com/EnterpriseX-Platform/OpenMeaning/security/advisories/new). Do not open a public issue.
Include what you found, how to reproduce it, and what an attacker could do with it. We will acknowledge the report
within five working days and keep you informed until it is fixed.

Especially welcome: SQL that passes `assertReadOnlySql` and writes, reads a file, reaches the network or runs long;
a way to make `draft` send a value of a column it treats as sensitive; anything that makes a tool overwrite a file a
person wrote.

## How the tools protect your data

- **Read-only, twice.** Every query passes a token-level guard (one `SELECT`/`WITH` statement; no writing words, no
  file, network or sleep functions) and runs on a read-only connection: a `READ ONLY` transaction with a statement
  timeout on PostgreSQL, a read-only file with `query_only` on SQLite. Connect with a database user that can only
  read as well: the database's own permissions are the first line.
- **What a model sees** during `draft` is names, types, counts, ranges and the common values of low-cardinality
  columns, never rows. Columns whose names suggest personal or secret data never have values sent, and
  `--samples 0` sends no values at all. Nothing is sent anywhere else.
- **Secrets.** Database passwords are never written to labels, logs or files. Prefer `OPENMEANING_DB` and
  `OPENMEANING_API_KEY` to command-line arguments.
- **MCP** serves published definitions only unless told otherwise, and its only database tool runs a governed
  metric's reviewed query.
