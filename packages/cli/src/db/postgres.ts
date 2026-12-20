/**
 * Postgres through pg. Every query runs in its own READ ONLY transaction with a statement timeout, and the session
 * defaults to read-only too. Still: connect as a user that can only read.
 */
import pg from "pg";
import { assertReadOnlySql } from "@open-meaning/core";
import { normalizeType, type Db, type Row, type TableInfo } from "./types.js";

const qualified = (schema: string, table: string) => (schema === "public" ? table : `${schema}.${table}`);

export async function openPostgres(url: string, opts: { timeoutMs: number; schemas?: string[] }): Promise<Db> {
  const client = new pg.Client({ connectionString: url, application_name: "openmeaning" });
  await client.connect();
  await client.query("SET default_transaction_read_only = on");
  const parsed = new URL(url);
  const label = `postgres://${parsed.username ? parsed.username + "@" : ""}${parsed.host}${parsed.pathname}`;
  const timeout = Math.max(1000, Math.floor(opts.timeoutMs));

  const inReadOnly = async <T>(fn: () => Promise<T>): Promise<T> => {
    await client.query("BEGIN READ ONLY");
    try {
      await client.query(`SET LOCAL statement_timeout = ${timeout}`);
      return await fn();
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
    }
  };
  const schemaFilter = opts.schemas?.length
    ? { sql: "n.nspname = ANY($1)", params: [opts.schemas] }
    : { sql: "n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_%'", params: [] as unknown[] };

  return {
    dialect: "postgres",
    label,
    introspect: () =>
      inReadOnly(async () => {
        const rels = await client.query(
          `SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND ${schemaFilter.sql} ORDER BY 1, 2`,
          schemaFilter.params,
        );
        const cols = await client.query(
          `SELECT n.nspname AS schema, c.relname AS name, a.attname AS column, format_type(a.atttypid, a.atttypmod) AS type
           FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r', 'p', 'v', 'm', 'f') AND ${schemaFilter.sql}
           ORDER BY 1, 2, a.attnum`,
          schemaFilter.params,
        );
        const cons = await client.query(
          `SELECT n.nspname AS schema, c.relname AS name, k.contype AS type, rn.nspname AS ref_schema, rc.relname AS ref_name,
             ARRAY(SELECT a.attname::text FROM unnest(k.conkey) WITH ORDINALITY u(num, i) JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.num ORDER BY u.i) AS cols,
             ARRAY(SELECT a.attname::text FROM unnest(k.confkey) WITH ORDINALITY u(num, i) JOIN pg_attribute a ON a.attrelid = k.confrelid AND a.attnum = u.num ORDER BY u.i) AS ref_cols
           FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
           LEFT JOIN pg_class rc ON rc.oid = k.confrelid LEFT JOIN pg_namespace rn ON rn.oid = rc.relnamespace
           WHERE k.contype IN ('p', 'f') AND ${schemaFilter.sql}`,
          schemaFilter.params,
        );
        const out = new Map<string, TableInfo>();
        for (const r of rels.rows) {
          out.set(`${r.schema}.${r.name}`, { name: qualified(r.schema, r.name), kind: r.kind === "v" || r.kind === "m" ? "view" : "table", columns: [], primaryKey: [], foreignKeys: [] });
        }
        for (const c of cols.rows) out.get(`${c.schema}.${c.name}`)?.columns.push({ name: c.column, type: normalizeType(c.type), rawType: c.type });
        for (const k of cons.rows) {
          const t = out.get(`${k.schema}.${k.name}`);
          if (!t) continue;
          if (k.type === "p") t.primaryKey = k.cols;
          else if (k.ref_name) t.foreignKeys.push({ columns: k.cols, refTable: qualified(k.ref_schema, k.ref_name), refColumns: k.ref_cols });
        }
        return [...out.values()];
      }),
    async query(sql: string): Promise<Row[]> {
      assertReadOnlySql(sql);
      return inReadOnly(async () => (await client.query(sql)).rows as Row[]);
    },
    async close() {
      await client.end();
    },
  };
}
