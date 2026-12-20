/**
 * DuckDB (a .duckdb / .ddb file) through @duckdb/node-api, opened read-only. The package is an optional dependency:
 * it ships prebuilt binaries for Windows, macOS and Linux, so no C++ toolchain is needed.
 */
import { assertReadOnlySql } from "@open-meaning/core";
import { normalizeType, type Db, type Row, type TableInfo } from "./types.js";

type Reader = { getRowObjects(): Array<Record<string, unknown>> };
type Connection = { runAndReadAll(sql: string): Promise<Reader>; closeSync?(): void; disconnectSync?(): void };
type Instance = { connect(): Promise<Connection>; closeSync?(): void };

/** DuckDB hands back BigInt, decimals and dates as objects; give callers plain numbers and strings. */
export function plain(v: unknown): unknown {
  if (typeof v === "bigint") return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  if (v && typeof v === "object") {
    const o = v as { toDouble?: () => number; toString(): string };
    if (typeof o.toDouble === "function") return o.toDouble();
    if (v instanceof Date) return v.toISOString();
    return o.toString();
  }
  return v;
}

export async function openDuckdb(file: string): Promise<Db> {
  let mod: { DuckDBInstance: { create(path: string, opts?: Record<string, string>): Promise<Instance> } };
  try {
    mod = (await import("@duckdb/node-api")) as unknown as typeof mod;
  } catch {
    throw new Error("DuckDB needs the @duckdb/node-api package: npm install @duckdb/node-api");
  }
  const { existsSync } = await import("node:fs");
  if (!existsSync(file)) throw new Error(`Can't open DuckDB file ${file}: it does not exist`);
  const instance = await mod.DuckDBInstance.create(file, { access_mode: "READ_ONLY" });
  const conn = await instance.connect();
  const all = async (sql: string): Promise<Row[]> => (await conn.runAndReadAll(sql)).getRowObjects().map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, plain(v)])));

  return {
    dialect: "duckdb",
    label: `duckdb:${file}`,
    async introspect(): Promise<TableInfo[]> {
      const name = (schema: unknown, table: unknown) => (schema === "main" ? String(table) : `${schema}.${table}`);
      const tables = await all(`SELECT table_schema, table_name, table_type FROM information_schema.tables WHERE table_schema NOT IN ('information_schema', 'pg_catalog') ORDER BY 1, 2`);
      const cols = await all(`SELECT table_schema, table_name, column_name, data_type FROM information_schema.columns WHERE table_schema NOT IN ('information_schema', 'pg_catalog') ORDER BY table_schema, table_name, ordinal_position`);
      const cons = await all(`SELECT schema_name, table_name, constraint_type, constraint_column_names, referenced_table, referenced_column_names FROM duckdb_constraints() WHERE constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY')`);
      const out = new Map<string, TableInfo>();
      for (const t of tables) out.set(name(t.table_schema, t.table_name), { name: name(t.table_schema, t.table_name), kind: t.table_type === "VIEW" ? "view" : "table", columns: [], primaryKey: [], foreignKeys: [] });
      for (const c of cols) out.get(name(c.table_schema, c.table_name))?.columns.push({ name: String(c.column_name), type: normalizeType(String(c.data_type)), rawType: String(c.data_type) });
      const list = (v: unknown) => (typeof v === "string" ? (JSON.parse(v.replace(/'/g, '"')) as string[]) : Array.isArray(v) ? v.map(String) : (v as { items?: unknown[] } | null)?.items?.map(String) ?? []);
      for (const k of cons) {
        const t = out.get(name(k.schema_name, k.table_name));
        if (!t) continue;
        if (k.constraint_type === "PRIMARY KEY") t.primaryKey = list(k.constraint_column_names);
        else if (k.referenced_table) t.foreignKeys.push({ columns: list(k.constraint_column_names), refTable: name(k.schema_name, k.referenced_table), refColumns: list(k.referenced_column_names) });
      }
      return [...out.values()];
    },
    async query(sql: string): Promise<Row[]> {
      assertReadOnlySql(sql);
      return all(sql);
    },
    async close() {
      conn.closeSync?.() ?? conn.disconnectSync?.();
      instance.closeSync?.();
    },
  };
}
