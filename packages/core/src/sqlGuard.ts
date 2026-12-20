/**
 * The read-only guard every query an OpenMeaning ontology tool runs goes through first:
 * metric SQL a person or a model wrote, and the probes the tools build.
 *
 * It is the second line, not the first. Connect with a database user that can
 * only read, and the CLI also opens every connection read-only (a read-only
 * transaction on Postgres, a read-only file on SQLite). This guard stops what
 * a read-only connection might still allow: reading files, reaching the
 * network, sleeping, several statements in one string.
 *
 * It works on tokens, not on a regular expression over the text, so a keyword
 * inside a string literal can't hide the rest of the query, and `createdAt` is
 * one word that never matches `create`. Syntax whose extent differs between
 * databases (dollar-quoted strings, E'…' and U&'…' literals, nested comments)
 * is refused rather than guessed at, and the query must pass however a
 * database reads strings and comments (ANSI, MySQL and BigQuery disagree about
 * backslashes, `#` and `--`).
 */

export class UnsafeSqlError extends Error {
  constructor(detail: string) {
    super(`SQL refused: ${detail}`);
    this.name = "UnsafeSqlError";
  }
}

/**
 * Words that write or change the schema. The query must start with SELECT or WITH and be one statement, so a
 * statement like COPY or SET can't start it; these are the ones that still do harm inside it (a data-modifying CTE,
 * SELECT … INTO). Kept short on purpose: a column named `export` or `comment` is ordinary.
 */
const FORBIDDEN_KEYWORDS = new Set([
  "insert", "update", "delete", "drop", "alter", "create", "truncate", "merge", "upsert",
  "grant", "revoke", "attach", "detach", "pragma", "vacuum", "reindex", "exec", "execute",
  // SELECT … INTO OUTFILE (MySQL file write) and SELECT … INTO new_table (Postgres DDL).
  "into",
]);
/** Forbidden as a statement word, fine as a function: REPLACE(text, a, b). */
const FORBIDDEN_UNLESS_CALLED = new Set(["replace"]);

/** Functions that read files, reach the network, sleep, or read the server's settings or catalog of secrets. */
const FORBIDDEN_FUNCTION_PREFIX =
  /^(read_|pg_read|pg_ls|pg_stat_file|pg_sleep|pg_terminate|pg_cancel|pg_reload|pg_rotate|pg_promote|pg_switch|pg_create|pg_drop|pg_logical|pg_replication|lo_|dblink|sqlite_|iceberg_|delta_|arrow_|parquet_|duckdb_|pragma_|postgres_|mysql_|st_read|http_|url_)/;
const FORBIDDEN_FUNCTIONS = new Set([
  "glob", "query", "query_table", "sniff_csv", "copy_database", "import_database",
  "current_setting", "set_config", "getvariable", "getenv", "which_secret", "write_log",
  "load_file", "sleep", "benchmark", "load_extension", "readfile", "writefile", "edit", "fts3_tokenizer",
  "current_query", "json_execute_serialized_sql", "json_serialize_sql", "json_deserialize_sql",
  "system", "shell", "xp_cmdshell", "openrowset", "opendatasource", "openquery",
]);

export type SqlToken = { kind: "word" | "quoted" | "string" | "number" | "punct" | "op"; value: string };
type Token = SqlToken;

/** Throws UnsafeSqlError unless `sql` is one read-only SELECT (or WITH … SELECT). */
export function assertReadOnlySql(sql: string): void {
  if (typeof sql !== "string") throw new UnsafeSqlError("not a string");
  if (sql.length > 20000) throw new UnsafeSqlError("longer than 20000 characters");
  for (const dialect of ["ansi", "mysql", "bigquery"] as const) check(tokenize(sql, dialect));
}

/** The same check as a yes/no with the reason. */
export function readOnlySqlProblem(sql: string): string | null {
  try {
    assertReadOnlySql(sql);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

function check(toks: Token[]): void {
  if (toks.length === 0) throw new UnsafeSqlError("empty query");
  const first = toks[0]!;
  if (!(first.kind === "word" && (first.value === "select" || first.value === "with"))) {
    throw new UnsafeSqlError("only SELECT (or WITH … SELECT) is allowed");
  }
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (t.kind !== "word") continue;
    const next = toks[i + 1];
    const called = next?.kind === "punct" && next.value === "(";
    if (FORBIDDEN_KEYWORDS.has(t.value) || (FORBIDDEN_UNLESS_CALLED.has(t.value) && !called)) {
      throw new UnsafeSqlError(`"${t.value.toUpperCase()}" is not allowed in a read-only query`);
    }
    if (called && (FORBIDDEN_FUNCTIONS.has(t.value) || FORBIDDEN_FUNCTION_PREFIX.test(t.value))) {
      throw new UnsafeSqlError(`the function ${t.value}() is not allowed`);
    }
  }
  // A quoted name that is really a path or a URL: DuckDB reads `FROM "data/x.parquet"` as a file.
  for (const t of toks) {
    if ((t.kind === "quoted") && (/[\\/]/.test(t.value) || /^[a-z]:/i.test(t.value) || /\.(csv|parquet|json|ndjson|db|duckdb|sqlite|txt|xlsx?)$/i.test(t.value))) {
      throw new UnsafeSqlError(`"${t.value}" looks like a file, not a table`);
    }
  }
  const semi = toks.findIndex((t) => t.kind === "punct" && t.value === ";");
  if (semi !== -1 && semi < toks.length - 1) throw new UnsafeSqlError("only one statement is allowed");
}

/** The guard's tokenizer, for other rules that read SQL. Throws UnsafeSqlError on syntax it refuses. */
export function tokenizeSql(sql: string, dialect: "ansi" | "mysql" | "bigquery" = "ansi"): Token[] {
  return tokenize(sql, dialect);
}

function tokenize(sql: string, dialect: "ansi" | "mysql" | "bigquery"): Token[] {
  const backslashes = dialect !== "ansi";
  const dashNeedsSpace = dialect === "mysql";
  const out: Token[] = [];
  const n = sql.length;
  let i = 0;
  const readQuoted = (quote: string): string => {
    let j = i + 1;
    let v = "";
    for (;;) {
      if (j >= n) throw new UnsafeSqlError("unterminated quote");
      if (backslashes && sql[j] === "\\") {
        if (j + 1 >= n) throw new UnsafeSqlError("unterminated quote");
        v += sql[j + 1];
        j += 2;
        continue;
      }
      if (sql[j] === quote) {
        if (sql[j + 1] === quote) {
          v += quote;
          j += 2;
          continue;
        }
        break;
      }
      v += sql[j++];
    }
    i = j + 1;
    return v;
  };
  while (i < n) {
    const c = sql[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === "-" && sql[i + 1] === "-" && (!dashNeedsSpace || i + 2 >= n || /\s/.test(sql[i + 2]!))) {
      while (i < n && sql[i] !== "\n") i++;
      continue;
    }
    if (backslashes && c === "#") {
      while (i < n && sql[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      const body = sql.slice(i + 2, end === -1 ? n : end);
      if (body.includes("/*")) throw new UnsafeSqlError("nested comments are not allowed");
      i = end === -1 ? n : end + 2;
      continue;
    }
    if (c === "$") {
      if (sql[i + 1] === "$" || /^\$[\p{L}_][\p{L}\p{N}_]*\$/u.test(sql.slice(i, i + 130))) {
        throw new UnsafeSqlError("dollar-quoted strings are not allowed; use single quotes");
      }
      out.push({ kind: "op", value: c });
      i++;
      continue;
    }
    if (c === "'" || c === '"') {
      const prev = out[out.length - 1];
      const glued = i > 0 && !/\s/.test(sql[i - 1]!);
      if (glued && prev?.kind === "word" && prev.value === "e" && c === "'") {
        throw new UnsafeSqlError("E'…' escape strings are not allowed; use a plain '…' string");
      }
      if (glued && prev?.kind === "op" && prev.value === "&" && /u/i.test(sql[i - 2] ?? "")) {
        throw new UnsafeSqlError("U&'…' unicode-escape literals are not allowed");
      }
      if (c === "'") out.push({ kind: "string", value: readQuoted("'") });
      else out.push({ kind: "quoted", value: readQuoted('"').toLowerCase() });
      continue;
    }
    if (c === "`") {
      out.push({ kind: "quoted", value: readQuoted("`").toLowerCase() });
      continue;
    }
    if (c === "[") {
      // SQL Server style [name] or DuckDB list indexing: punctuation either way.
      out.push({ kind: "op", value: c });
      i++;
      continue;
    }
    if (/[\p{L}_]/u.test(c)) {
      let j = i + 1;
      while (j < n && /[\p{L}\p{M}\p{N}_$]/u.test(sql[j]!)) j++;
      out.push({ kind: "word", value: sql.slice(i, j).toLowerCase() });
      i = j;
      continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i + 1;
      while (j < n && /[0-9.eE]/.test(sql[j]!)) j++;
      out.push({ kind: "number", value: sql.slice(i, j) });
      i = j;
      continue;
    }
    if ("(),.;".includes(c)) {
      out.push({ kind: "punct", value: c });
      i++;
      continue;
    }
    out.push({ kind: "op", value: c });
    i++;
  }
  return out;
}

/** The bare names a query reads FROM or JOINs, lower-cased and unquoted (CTE names included). For checks, not for security. */
export function tablesNamedIn(sql: string): string[] {
  let toks: Token[];
  try {
    toks = tokenize(sql, "ansi");
  } catch {
    return [];
  }
  const out = new Set<string>();
  for (let i = 0; i < toks.length - 1; i++) {
    const t = toks[i]!;
    if (t.kind === "word" && (t.value === "from" || t.value === "join")) {
      let j = i + 1;
      const parts: string[] = [];
      while (j < toks.length) {
        const p = toks[j]!;
        if (p.kind === "word" || p.kind === "quoted") parts.push(p.value);
        else break;
        if (toks[j + 1]?.kind === "punct" && toks[j + 1]!.value === ".") j += 2;
        else break;
      }
      if (parts.length) out.add(parts.join("."));
    }
  }
  return [...out];
}
