import { existsSync } from "node:fs";
import type { Db } from "./types.js";

export * from "./types.js";

/**
 * Open a read-only connection from a URL or a path:
 *   postgres://user@host:5432/db (or postgresql://)
 *   duckdb:path/to/file.duckdb, or a path ending .duckdb / .ddb
 *   sqlite:path/to/file.db, file:path/to/file.db, or a path to an existing .db / .sqlite / .sqlite3 file
 */
export async function openDb(target: string, opts: { timeoutMs?: number; schemas?: string[] } = {}): Promise<Db> {
  const timeoutMs = opts.timeoutMs ?? 30000;
  if (/^postgres(ql)?:\/\//i.test(target)) {
    const { openPostgres } = await import("./postgres.js");
    return openPostgres(target, { timeoutMs, ...(opts.schemas ? { schemas: opts.schemas } : {}) });
  }
  if (/^duckdb:/i.test(target) || /\.(duckdb|ddb)$/i.test(target)) {
    const { openDuckdb } = await import("./duckdb.js");
    return openDuckdb(target.replace(/^duckdb:(\/\/)?/i, ""));
  }
  const file = target.replace(/^(sqlite|file):(\/\/)?/i, "");
  if (/^(sqlite|file):/i.test(target) || /\.(db|sqlite3?)$/i.test(target) || existsSync(target)) {
    const { openSqlite } = await import("./sqlite.js");
    return openSqlite(file);
  }
  throw new Error(`Can't open "${redact(target)}": use postgres://…, a SQLite file or a DuckDB file (MySQL is planned).`);
}

/** A connection string without its password, for messages. */
export function redact(target: string): string {
  return target.replace(/(\/\/[^:/@]+):[^@]*@/, "$1:***@");
}
