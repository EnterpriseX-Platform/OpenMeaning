// Make a drifted copy of the sample database, for `openmeaning check` to catch. The original is left alone.
//
//   node examples/quickstart/drift.mjs [duplicate|rename] [out.db]
//
//   duplicate (default)  The November load ran twice: every November invoice and its lines are in the database two
//                        times. Every query, the governed ones included, now over-counts November. check fails: the
//                        invoice key is no longer unique and invoice_lines no longer join to one invoice.
//   rename               A migration renamed invoices.amount to amount_satang. check fails: the described column is
//                        gone and every metric that reads it no longer runs.
import { copyFileSync, existsSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openWritableSqlite } from "../lib/sqlite-writer.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const kind = process.argv[2] ?? "duplicate";
const src = path.join(here, "sales.db");
const out = process.argv[3] ?? path.join(here, "sales-drifted.db");
if (!existsSync(src)) throw new Error("No sample database yet: run node examples/quickstart/make-db.mjs");
if (existsSync(out)) rmSync(out);
copyFileSync(src, out);

const db = await openWritableSqlite(out);
if (kind === "duplicate") {
  // The loader writes to a copy of the table without its primary key, as many staging loads do.
  db.exec("PRAGMA foreign_keys = OFF"); // better-sqlite3 turns them on; node:sqlite too
  db.exec(`
BEGIN;
CREATE TABLE invoices_loaded (invoice_no TEXT, customer_id TEXT, issued_on TEXT, status INTEGER, amount INTEGER);
INSERT INTO invoices_loaded SELECT * FROM invoices;
INSERT INTO invoices_loaded SELECT * FROM invoices WHERE issued_on >= '2026-11-01';
INSERT INTO invoice_lines (invoice_no, sku, qty, line_amount)
  SELECT invoice_no, sku, qty, line_amount FROM invoice_lines WHERE invoice_no IN (SELECT invoice_no FROM invoices WHERE issued_on >= '2026-11-01');
DROP TABLE invoices;
ALTER TABLE invoices_loaded RENAME TO invoices;
COMMIT;`);
  console.log(`Wrote ${path.relative(process.cwd(), out)}: the November load ran twice.`);
} else if (kind === "rename") {
  db.exec("ALTER TABLE invoices RENAME COLUMN amount TO amount_satang");
  console.log(`Wrote ${path.relative(process.cwd(), out)}: invoices.amount is now invoices.amount_satang.`);
} else {
  throw new Error(`unknown drift "${kind}": use duplicate or rename`);
}
db.close();
