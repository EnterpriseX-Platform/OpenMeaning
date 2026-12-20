import type { ColumnTypeT, DialectT } from "@open-meaning/core";

export type ColumnInfo = { name: string; type: ColumnTypeT; rawType: string };
export type ForeignKey = { columns: string[]; refTable: string; refColumns: string[] };
export type TableInfo = { name: string; kind: "table" | "view"; columns: ColumnInfo[]; primaryKey: string[]; foreignKeys: ForeignKey[] };
export type Row = Record<string, unknown>;

/**
 * A read-only connection. `query` runs only what passes assertReadOnlySql, inside a read-only transaction or on a
 * read-only file. `introspect` reads the catalog with the tool's own fixed queries.
 */
export interface Db {
  readonly dialect: DialectT;
  /** Where it points, without any password. */
  readonly label: string;
  introspect(): Promise<TableInfo[]>;
  query(sql: string): Promise<Row[]>;
  close(): Promise<void>;
}

/** Map a database's type name onto the ontology's column types. */
export function normalizeType(raw: string): ColumnTypeT {
  const t = raw.toLowerCase();
  if (!t) return "unknown";
  if (/bool/.test(t)) return "boolean";
  if (/^(tiny|small|medium|big)?int(eger)?\d*\b|^(small|big)?serial\b/.test(t)) return "integer";
  if (/numeric|decimal|real|float|double|money|number/.test(t)) return "number";
  if (/timestamp|datetime/.test(t)) return "datetime";
  if (/^date$/.test(t)) return "date";
  if (/char|text|clob|string|uuid|citext|enum|json|varchar/.test(t)) return "text";
  return "unknown";
}
