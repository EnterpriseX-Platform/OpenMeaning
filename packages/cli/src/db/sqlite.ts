/**
 * SQLite, opened read-only (the file must exist) with query_only on.
 *
 * Two drivers, the first that loads wins:
 *   1. better-sqlite3 (an optional dependency; a native module).
 *   2. node:sqlite, built into Node 22.13 and later. No install and no C++ toolchain, so a fresh clone works on
 *      Windows too. Set OPENMEANING_SQLITE_DRIVER=node (or better-sqlite3) to choose one.
 */
import { assertReadOnlySql, quoteIdent } from "@open-meaning/core";
import { normalizeType, type Db, type Row, type TableInfo } from "./types.js";

type Statement = { all(...p: unknown[]): unknown[] };
/** What both drivers offer, once opened. */
type Conn = { all(sql: string): unknown[]; exec(sql: string): void; close(): void; driver: string };

async function openBetterSqlite3(file: string): Promise<Conn> {
  type Database = { prepare(sql: string): Statement; exec(sql: string): void; close(): void };
  const Ctor = ((await import("better-sqlite3")) as unknown as { default: new (file: string, opts: Record<string, unknown>) => Database }).default;
  const db = new Ctor(file, { readonly: true, fileMustExist: true });
  return { all: (sql) => db.prepare(sql).all(), exec: (sql) => db.exec(sql), close: () => db.close(), driver: "better-sqlite3" };
}

async function openNodeSqlite(file: string): Promise<Conn> {
  type Database = { prepare(sql: string): Statement; exec(sql: string): void; close(): void };
  // node:sqlite announces itself as experimental on first load; that line is noise on a CLI's stderr.
  const emit = process.emitWarning;
  process.emitWarning = ((w: string | Error, ...rest: unknown[]) => {
    const text = typeof w === "string" ? w : w.message;
    if (/SQLite is an experimental feature/i.test(text)) return;
    return (emit as (...a: unknown[]) => void).call(process, w, ...rest);
  }) as typeof process.emitWarning;
  let mod: { DatabaseSync: new (file: string, opts: Record<string, unknown>) => Database };
  try {
    // Loaded through require: some bundlers and test runners do not know node:sqlite yet and break an import.
    const { createRequire } = await import("node:module");
    mod = createRequire(import.meta.url)("node:sqlite") as typeof mod;
  } finally {
    process.emitWarning = emit;
  }
  const { existsSync } = await import("node:fs");
  if (!existsSync(file)) throw new Error(`unable to open database file: ${file} does not exist`);
  const db = new mod.DatabaseSync(file, { readOnly: true });
  // node:sqlite hands back rows without a prototype; give callers plain objects like better-sqlite3 does.
  return { all: (sql) => db.prepare(sql).all().map((r) => ({ ...(r as object) })), exec: (sql) => db.exec(sql), close: () => db.close(), driver: "node:sqlite" };
}

/** Open whichever SQLite driver is available, read-only. */
export async function openSqliteConn(file: string): Promise<Conn> {
  const want = (process.env.OPENMEANING_SQLITE_DRIVER ?? "").toLowerCase();
  const order = want === "node" || want === "node:sqlite" ? [openNodeSqlite] : want === "better-sqlite3" ? [openBetterSqlite3] : [openBetterSqlite3, openNodeSqlite];
  const failures: string[] = [];
  for (const open of order) {
    let conn: Conn;
    try {
      conn = await open(file);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // The file itself is the problem, not the driver: say so rather than trying the next driver.
      if (/unable to open database|does not exist|not a database|SQLITE_CANTOPEN/i.test(msg)) throw new Error(`Can't open SQLite file ${file}: ${msg}`);
      failures.push(msg.split("\n")[0]!);
      continue;
    }
    return conn;
  }
  throw new Error(
    `SQLite needs a driver: use Node 22.13 or later (node:sqlite is built in), or npm install better-sqlite3. (${failures.join("; ")})`,
  );
}

export async function openSqlite(file: string): Promise<Db> {
  const db = await openSqliteConn(file);
  db.exec("PRAGMA query_only = ON");
  const pragma = (sql: string) => db.all(`PRAGMA ${sql}`);
  return {
    dialect: "sqlite",
    label: `sqlite:${file}`,
    async introspect(): Promise<TableInfo[]> {
      const rows = db.all("SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name") as Array<{ name: string; type: string }>;
      return rows.map((r) => {
        const q = quoteIdent(r.name, "sqlite");
        const cols = pragma(`table_info(${q})`) as Array<{ name: string; type: string; pk: number }>;
        const fks = pragma(`foreign_key_list(${q})`) as Array<{ id: number; seq: number; table: string; from: string; to: string | null }>;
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
      return db.all(sql) as Row[];
    },
    async close() {
      db.close();
    },
  };
}
