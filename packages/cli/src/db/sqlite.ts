/** SQLite through better-sqlite3, opened read-only (the file must exist) with query_only on. */
import { assertReadOnlySql, quoteIdent } from "@openmeaning/core";
import { normalizeType, type Db, type Row, type TableInfo } from "./types.js";

type Statement = { all(...p: unknown[]): unknown[] };
type Database = { prepare(sql: string): Statement; pragma(sql: string, opts?: { simple?: boolean }): unknown; close(): void };

export async function openSqlite(file: string): Promise<Db> {
  let Ctor: new (file: string, opts: Record<string, unknown>) => Database;
  try {
    Ctor = ((await import("better-sqlite3")) as unknown as { default: typeof Ctor }).default;
  } catch {
    throw new Error("SQLite needs the better-sqlite3 package: npm install better-sqlite3");
  }
  const db = new Ctor(file, { readonly: true, fileMustExist: true });
  db.pragma("query_only = ON");
  return {
    dialect: "sqlite",
    label: `sqlite:${file}`,
    async introspect(): Promise<TableInfo[]> {
      const rows = db.prepare("SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string; type: string }>;
      return rows.map((r) => {
        const q = quoteIdent(r.name, "sqlite");
        const cols = db.pragma(`table_info(${q})`) as Array<{ name: string; type: string; pk: number }>;
        const fks = db.pragma(`foreign_key_list(${q})`) as Array<{ id: number; seq: number; table: string; from: string; to: string | null }>;
        const byId = new Map<number, { columns: string[]; refTable: string; refColumns: string[] }>();
        for (const fk of fks.sort((a, b) => a.id - b.id || a.seq - b.seq)) {
          const e = byId.get(fk.id) ?? { columns: [], refTable: fk.table, refColumns: [] };
          e.columns.push(fk.from);
          if (fk.to) e.refColumns.push(fk.to);
          byId.set(fk.id, e);
        }
        return {
          name: r.name,
          kind: r.type === "view" ? "view" : "table",
          columns: cols.map((c) => ({ name: c.name, type: normalizeType(c.type), rawType: c.type })),
          primaryKey: cols.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name),
          foreignKeys: [...byId.values()].filter((f) => f.refColumns.length === f.columns.length),
        };
      });
    },
    async query(sql: string): Promise<Row[]> {
      assertReadOnlySql(sql);
      return db.prepare(sql).all() as Row[];
    },
    async close() {
      db.close();
    },
  };
}
