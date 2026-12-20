/**
 * What a model is shown about each table: row count, and per column how full it is, how many distinct values, the
 * range, and the most common values of a low-cardinality column (the codes). A column whose name says it holds
 * personal or secret data never has a value sent; `samples: 0` sends no values at all.
 */
import { columnProfileSql, topValuesSql } from "@open-meaning/core";
import type { Db, TableInfo } from "./db/index.js";

export type ColumnProfile = {
  name: string;
  type: string;
  nonNull: number;
  distinct: number;
  min?: string;
  max?: string;
  top?: Array<{ value: string; rows: number }>;
  sensitive?: true;
};
export type TableProfile = { name: string; kind: "table" | "view"; rows: number; columns: ColumnProfile[]; primaryKey: string[]; error?: string };

/** Names that suggest personal or secret data, in English and Thai. */
export const SENSITIVE_NAME =
  /(e-?mail|phone|mobile|^tel$|telephone|password|passwd|secret|token|api_?key|ssn|citizen|national_?id|id_?card|passport|tax_?id|address|birth|dob|salary|iban|account_?(no|num)|card_?(no|num)|อีเมล|โทรศัพท์|เบอร์|ที่อยู่|เลขบัตร|บัตรประชาชน|รหัสผ่าน|เงินเดือน)/i;

const CHUNK = 30;
const MAX_TEXT = 80;
const cut = (v: unknown) => (v === null || v === undefined ? undefined : String(v).slice(0, MAX_TEXT));
const n = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0)) || 0;

export async function profileTable(db: Db, t: TableInfo, opts: { samples: number; maxColumns: number }): Promise<TableProfile> {
  const cols = t.columns.slice(0, opts.maxColumns);
  const base: TableProfile = { name: t.name, kind: t.kind, rows: 0, columns: [], primaryKey: t.primaryKey };
  try {
    for (let i = 0; i < Math.max(cols.length, 1); i += CHUNK) {
      const chunk = cols.slice(i, i + CHUNK);
      const row = (await db.query(columnProfileSql(t.name, chunk.map((c) => c.name), db.dialect)))[0] ?? {};
      base.rows = n(row.row_count);
      chunk.forEach((c, j) => {
        const sensitive = SENSITIVE_NAME.test(c.name);
        const showValues = opts.samples > 0 && !sensitive;
        base.columns.push({
          name: c.name,
          type: c.type === "unknown" ? c.rawType || "unknown" : c.type,
          nonNull: n(row[`nn_${j}`]),
          distinct: n(row[`d_${j}`]),
          ...(showValues && cut(row[`mn_${j}`]) !== undefined ? { min: cut(row[`mn_${j}`])! } : {}),
          ...(showValues && cut(row[`mx_${j}`]) !== undefined ? { max: cut(row[`mx_${j}`])! } : {}),
          ...(sensitive ? { sensitive: true as const } : {}),
        });
      });
    }
    if (opts.samples > 0) {
      for (const c of base.columns) {
        if (c.sensitive || c.distinct < 1 || c.distinct > 30 || /date|time/i.test(c.type)) continue;
        const rows = await db.query(topValuesSql(t.name, c.name, Math.min(opts.samples, 30), db.dialect));
        c.top = rows.map((r) => ({ value: cut(r.value) ?? "", rows: n(r.n) }));
      }
    }
  } catch (e) {
    base.error = e instanceof Error ? e.message : String(e);
  }
  return base;
}
