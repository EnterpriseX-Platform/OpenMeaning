export type WritableSqlite = {
  exec(sql: string): void;
  prepare(sql: string): { run(...values: unknown[]): unknown; all(...values: unknown[]): unknown[] };
  close(): void;
};
export function openWritableSqlite(file: string): Promise<WritableSqlite>;
