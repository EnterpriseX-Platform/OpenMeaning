import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { openDb, type Db } from "../src/db/index.js";
import { CLI, ROOT, tempDir } from "./helpers.js";
import { execFileSync } from "node:child_process";

const QS = path.join(ROOT, "examples", "quickstart");
let hasDuck = true;
try {
  await import("@duckdb/node-api");
} catch {
  hasDuck = false;
}

describe.skipIf(!hasDuck)("DuckDB adapter", () => {
  let db: Db;
  let file: string;
  beforeAll(async () => {
    const dir = tempDir();
    file = path.join(dir, "sales.duckdb");
    execFileSync(process.execPath, [path.join(QS, "make-db.mjs"), path.join(dir, "sales.db")], { stdio: "ignore" });
    // Copy the SQLite sample into DuckDB with DuckDB's own sqlite scanner is not assumed; rebuild through rows.
    const { DuckDBInstance } = await import("@duckdb/node-api");
    const inst = await DuckDBInstance.create(file);
    const c = await inst.connect();
    await c.run(`CREATE TABLE customers (customer_id VARCHAR PRIMARY KEY, name VARCHAR, segment VARCHAR, province VARCHAR, created_on VARCHAR)`);
    await c.run(`CREATE TABLE products (sku VARCHAR PRIMARY KEY, name VARCHAR, category VARCHAR, list_price BIGINT)`);
    await c.run(`CREATE TABLE invoices (invoice_no VARCHAR PRIMARY KEY, customer_id VARCHAR REFERENCES customers(customer_id), issued_on VARCHAR, status INTEGER, amount BIGINT)`);
    await c.run(`CREATE TABLE invoice_lines (line_id INTEGER PRIMARY KEY, invoice_no VARCHAR REFERENCES invoices(invoice_no), sku VARCHAR REFERENCES products(sku), qty INTEGER, line_amount BIGINT)`);
    await c.run(`INSERT INTO customers VALUES ('C1','A','SMB','Bangkok','2024-01-01'), ('C2','B','ENT','Phuket','2024-02-01')`);
    await c.run(`INSERT INTO products VALUES ('P1','Laptop','Hardware',3290000)`);
    await c.run(`INSERT INTO invoices VALUES ('I1','C1','2026-01-05',2,6580000), ('I2','C2','2026-02-05',9,3290000)`);
    await c.run(`INSERT INTO invoice_lines VALUES (1,'I1','P1',1,3290000), (2,'I1','P1',1,3290000), (3,'I2','P1',1,3290000)`);
    c.closeSync();
    inst.closeSync();
    db = await openDb(file);
  });
  afterAll(() => db?.close());

  it("reads the catalog with keys and foreign keys", async () => {
    const tables = await db.introspect();
    expect(tables.map((t) => t.name)).toEqual(["customers", "invoice_lines", "invoices", "products"]);
    const inv = tables.find((t) => t.name === "invoices")!;
    expect(inv.primaryKey).toEqual(["invoice_no"]);
    expect(inv.foreignKeys).toEqual([{ columns: ["customer_id"], refTable: "customers", refColumns: ["customer_id"] }]);
    expect(inv.columns.find((c) => c.name === "amount")?.type).toBe("integer");
    expect(db.dialect).toBe("duckdb");
  });

  it("returns plain numbers, and refuses anything but a single read", async () => {
    expect(await db.query("SELECT SUM(amount) AS n, SUM(amount) / 100.0 AS baht FROM invoices")).toEqual([{ n: 9870000, baht: 98700 }]);
    await expect(db.query("DELETE FROM invoices")).rejects.toThrow();
    await expect(db.query("SELECT * FROM read_csv('x.csv')")).rejects.toThrow();
  });

  it("is read-only at the connection too", async () => {
    // Bypass the guard on purpose: the file itself must refuse a write.
    const { DuckDBInstance } = await import("@duckdb/node-api");
    const ro = await DuckDBInstance.create(file, { access_mode: "READ_ONLY" });
    const c = await ro.connect();
    await expect(c.run("DELETE FROM invoices")).rejects.toThrow();
    c.closeSync();
    ro.closeSync();
  });

  it("works through the CLI: check passes a matching ontology", () => {
    const ont = path.join(tempDir(), "ontology");
    const draft = spawnSync(process.execPath, [CLI, "draft", ont, "--db", file, "--offline", "--name", "duck"], { encoding: "utf8" });
    expect(draft.status).toBe(0);
    const check = spawnSync(process.execPath, [CLI, "check", ont, "--db", file], { encoding: "utf8" });
    expect(check.status).toBe(0);
    expect(check.stdout).toContain("duckdb:");
  });
});
