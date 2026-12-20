/**
 * Against a real PostgreSQL. Runs only when OPENMEANING_TEST_PG names a THROWAWAY database this test may fill
 * (it drops and creates the example's five tables in it), for example:
 *   docker run -d --rm -e POSTGRES_PASSWORD=test -e POSTGRES_DB=ontology_test -p 127.0.0.1:5448:5432 postgres:16-alpine
 *   OPENMEANING_TEST_PG=postgres://postgres:test@127.0.0.1:5448/ontology_test npm test
 */
import { openWritableSqlite } from "../../../examples/lib/sqlite-writer.mjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { openDb, type Db } from "../src/db/index.js";
import { checkOntology } from "../src/check.js";
import { loadOntology } from "../src/files.js";
import { exampleDb, exampleOntology } from "./helpers.js";

const URL = process.env.OPENMEANING_TEST_PG;

describe.skipIf(!URL)("PostgreSQL adapter", () => {
  let db: Db;

  beforeAll(async () => {
    // Copy the fictional SQLite example into Postgres with a separate, writable connection.
    const src = await openWritableSqlite(exampleDb());
    const w = new pg.Client({ connectionString: URL });
    await w.connect();
    try {
      await w.query(`
        DROP TABLE IF EXISTS disbursements, budget_requests, budget_requests_fy2568, agencies, provinces CASCADE;
        DROP SEQUENCE IF EXISTS ticket_seq;
        CREATE SEQUENCE ticket_seq;
        CREATE TABLE provinces (province_code text PRIMARY KEY, name_th text NOT NULL, name_en text NOT NULL, region text NOT NULL);
        CREATE TABLE agencies (agency_code text PRIMARY KEY, name_th text NOT NULL, name_en text NOT NULL, ministry_en text NOT NULL, province_code text NOT NULL);
        CREATE TABLE budget_requests (request_id text PRIMARY KEY, fiscal_year integer NOT NULL, agency_code text NOT NULL REFERENCES agencies(agency_code),
          project_name text NOT NULL, budget_class text NOT NULL, requested_thb numeric(16,2) NOT NULL, approved_thb numeric(16,2), status text NOT NULL, submitted_on date NOT NULL);
        CREATE TABLE budget_requests_fy2568 (LIKE budget_requests INCLUDING ALL);
        CREATE TABLE disbursements (disbursement_id bigint PRIMARY KEY, request_id text NOT NULL, fiscal_month text NOT NULL, amount_thb numeric(16,2) NOT NULL);
      `);
      for (const t of ["provinces", "agencies", "budget_requests", "budget_requests_fy2568", "disbursements"]) {
        const rows = src.prepare(`SELECT * FROM ${t}`).all() as Array<Record<string, unknown>>;
        const cols = Object.keys(rows[0]!);
        for (let i = 0; i < rows.length; i += 200) {
          const chunk = rows.slice(i, i + 200);
          const values = chunk.map((_, r) => `(${cols.map((_, c) => `$${r * cols.length + c + 1}`).join(", ")})`).join(", ");
          await w.query(`INSERT INTO ${t} (${cols.join(", ")}) VALUES ${values}`, chunk.flatMap((row) => cols.map((c) => row[c])));
        }
      }
    } finally {
      src.close();
      await w.end();
    }
    db = await openDb(URL!, { timeoutMs: 1500 });
  });
  afterAll(async () => db?.close());

  it("reads the catalog with keys, foreign keys and types", async () => {
    const tables = await db.introspect();
    expect(tables.map((t) => t.name)).toEqual(expect.arrayContaining(["agencies", "budget_requests", "budget_requests_fy2568", "disbursements", "provinces"]));
    const req = tables.find((t) => t.name === "budget_requests")!;
    expect(req.primaryKey).toEqual(["request_id"]);
    expect(req.foreignKeys).toEqual([{ columns: ["agency_code"], refTable: "agencies", refColumns: ["agency_code"] }]);
    expect(Object.fromEntries(req.columns.map((c) => [c.name, c.type]))).toMatchObject({ fiscal_year: "integer", requested_thb: "number", submitted_on: "date", status: "text" });
  });

  it("proves the example ontology, written for SQLite, on Postgres too", async () => {
    const { ontology } = await loadOntology(exampleOntology());
    const r = await checkOntology(db, { ...ontology, dialect: "postgres" });
    expect(r.issues.filter((i) => i.level === "error")).toEqual([]);
    expect(r.counts.passed).toBe(17);
  });

  it("refuses a write the guard lets through, in its read-only transaction", async () => {
    // nextval() changes a sequence; the guard does not know that, the read-only transaction does.
    await expect(db.query("SELECT nextval('ticket_seq') AS n")).rejects.toThrow(/read-only/);
  });

  it("stops a query at the time limit", async () => {
    await expect(db.query("SELECT COUNT(*) AS n FROM generate_series(1, 200000000) a")).rejects.toThrow(/timeout|cancel/i);
  });

  it("never puts the password in its label", () => {
    expect(db.label).not.toContain(":test@");
  });
});
