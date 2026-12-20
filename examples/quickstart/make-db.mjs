// Builds examples/quickstart/sales.db: a small, FICTIONAL sales database with three traps an agent falls into when
// it sees only the schema. Every company, product and figure is made up. The same seed always gives the same file.
//
//   node examples/quickstart/make-db.mjs [out.db]
//
// The traps:
//   1. Units.      invoices.amount and invoice_lines.line_amount are in satang (1 baht = 100 satang).
//   2. Codes.      invoices.status is 1 = issued and still unpaid, 2 = paid, 9 = cancelled. Cancelled invoices are not
//                  revenue, and "1" does not mean "done".
//   3. Fan-out.    An invoice has several lines. Join invoices to invoice_lines and SUM(invoices.amount), and each
//                  invoice is counted once per line.
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openWritableSqlite } from "../lib/sqlite-writer.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = process.argv[2] ?? path.join(here, "sales.db");
if (existsSync(out)) rmSync(out);

let seed = 2026;
const rand = () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = (xs) => xs[Math.floor(rand() * xs.length)];
const between = (a, b) => a + Math.floor(rand() * (b - a + 1));

const provinces = ["Bangkok", "Chiang Mai", "Khon Kaen", "Chon Buri", "Songkhla", "Phuket", "Nonthaburi"];
const firstWords = ["Siam", "Lanna", "Andaman", "Chao Phraya", "Isan", "Golden", "Lotus", "Orchid", "Teak", "Monsoon", "Riverside", "Northern"];
const lastWords = ["Trading", "Logistics", "Foods", "Clinic", "Hotel", "Engineering", "Retail", "Studio", "Farms", "Motors"];
// [sku, name, category, unit price in baht]
const products = [
  ["HW-LAP-14", "Laptop 14-inch", "Hardware", 32900],
  ["HW-MON-27", "Monitor 27-inch", "Hardware", 8990],
  ["HW-POS-01", "POS terminal", "Hardware", 15500],
  ["HW-PRN-02", "Receipt printer", "Hardware", 4290],
  ["SW-ERP-YR", "ERP licence, one year", "Software", 48000],
  ["SW-POS-MO", "POS software, one month", "Software", 990],
  ["SW-SEC-YR", "Endpoint security, one year", "Software", 1590],
  ["SV-INST", "On-site installation", "Services", 3500],
  ["SV-TRAIN", "Training day", "Services", 12000],
  ["SV-SUP-MO", "Support plan, one month", "Services", 2500],
];

const db = await openWritableSqlite(out);
db.exec(`
CREATE TABLE customers (
  customer_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  segment TEXT NOT NULL,
  province TEXT NOT NULL,
  created_on TEXT NOT NULL
);
CREATE TABLE products (
  sku TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  list_price INTEGER NOT NULL
);
CREATE TABLE invoices (
  invoice_no TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(customer_id),
  issued_on TEXT NOT NULL,
  status INTEGER NOT NULL,
  amount INTEGER NOT NULL
);
CREATE TABLE invoice_lines (
  line_id INTEGER PRIMARY KEY,
  invoice_no TEXT NOT NULL REFERENCES invoices(invoice_no),
  sku TEXT NOT NULL REFERENCES products(sku),
  qty INTEGER NOT NULL,
  line_amount INTEGER NOT NULL
);
`);

db.exec("BEGIN");
const insC = db.prepare("INSERT INTO customers VALUES (?, ?, ?, ?, ?)");
const customers = [];
for (let i = 0; i < 80; i++) {
  const id = `C${String(1001 + i)}`;
  const segment = rand() < 0.75 ? "SMB" : "ENT";
  customers.push({ id, segment });
  const month = String(between(1, 12)).padStart(2, "0");
  insC.run(id, `${pick(firstWords)} ${pick(lastWords)} ${i + 1}`, segment, pick(provinces), `${between(2022, 2025)}-${month}-${String(between(1, 28)).padStart(2, "0")}`);
}

const insP = db.prepare("INSERT INTO products VALUES (?, ?, ?, ?)");
for (const [sku, name, category, price] of products) insP.run(sku, name, category, price * 100);

const insI = db.prepare("INSERT INTO invoices VALUES (?, ?, ?, ?, ?)");
const insL = db.prepare("INSERT INTO invoice_lines (invoice_no, sku, qty, line_amount) VALUES (?, ?, ?, ?)");
for (let i = 0; i < 640; i++) {
  const no = `INV-26-${String(i + 1).padStart(4, "0")}`;
  const c = pick(customers);
  const month = between(1, 11);
  const issued = `2026-${String(month).padStart(2, "0")}-${String(between(1, 28)).padStart(2, "0")}`;
  const r = rand();
  // Recent invoices are more often still unpaid; about one in ten is cancelled.
  const status = r < 0.1 ? 9 : r < (month >= 10 ? 0.55 : 0.22) ? 1 : 2;
  const lines = between(1, c.segment === "ENT" ? 6 : 4);
  let total = 0;
  const rows = [];
  for (let k = 0; k < lines; k++) {
    const [sku, , , price] = pick(products);
    const qty = between(1, c.segment === "ENT" ? 12 : 3);
    const discount = c.segment === "ENT" && rand() < 0.4 ? 0.9 : 1;
    const amount = Math.round(price * 100 * qty * discount); // satang
    total += amount;
    rows.push([no, sku, qty, amount]);
  }
  insI.run(no, c.id, issued, status, total);
  for (const row of rows) insL.run(...row);
}
db.exec("COMMIT");
db.close();
console.log(`Wrote ${path.relative(process.cwd(), out) || out} (fictional data).`);
