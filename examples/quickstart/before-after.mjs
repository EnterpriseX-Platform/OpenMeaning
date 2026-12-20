// The before/after demo: three questions about the fictional sales database, answered twice.
//
//   BEFORE  the SQL an agent typically writes when all it has is the schema (CREATE TABLE statements).
//   AFTER   the same questions through the OpenMeaning MCP server, the way Claude, Cursor or your own agent calls it:
//           check_answerable -> get_metric -> run_metric.
//
// No model and no API key: the "before" queries are fixed, so the run is reproducible. They are the three classic
// mistakes (units, codes, join fan-out), not the output of one particular model. To see a live agent make them, add
// sales.db to an agent as a plain SQLite database, then add the MCP server instead (docs/before-after.md).
//
//   node examples/quickstart/before-after.mjs [--db file] [--ontology dir]
import path from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fanoutProblems } from "@open-meaning/core";
import { openDb } from "@open-meaning/cli";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const cli = path.join(root, "packages", "cli", "dist", "index.js");
const { values } = parseArgs({ options: { db: { type: "string" }, ontology: { type: "string" } } });
const dbFile = path.resolve(values.db ?? path.join(here, "sales.db"));
const ontologyDir = path.resolve(values.ontology ?? path.join(here, "ontology"));
if (!existsSync(cli)) throw new Error("Build first: npm run build");
if (!existsSync(dbFile)) throw new Error(`No database at ${dbFile}: run node examples/quickstart/make-db.mjs`);

const QUESTIONS = [
  {
    ask: "What was our revenue this year?",
    naive: "SELECT SUM(amount) AS revenue FROM invoices",
    wrong: "amount is in satang, not baht (100x), and cancelled invoices (status 9) are counted",
  },
  {
    ask: "How much hardware revenue did we make?",
    naive: `SELECT SUM(i.amount) / 100.0 AS revenue
FROM invoices i
JOIN invoice_lines l ON l.invoice_no = i.invoice_no
JOIN products p ON p.sku = l.sku
WHERE p.category = 'Hardware'`,
    wrong: "join fan-out: each invoice's total is added once per Hardware line, and the total includes its non-Hardware lines and cancelled invoices",
  },
  {
    ask: "How much have customers paid us?",
    naive: "SELECT SUM(amount) / 100.0 AS paid FROM invoices WHERE status = 1",
    wrong: "status 1 means issued and NOT yet paid; paid is 2",
  },
];

const fmt = (n) => (typeof n === "number" ? n.toLocaleString("en-US", { maximumFractionDigits: 2 }) : String(n));
const line = (s = "") => process.stdout.write(s + "\n");
const text = (r) => JSON.parse(r.content[0].text);

const client = new Client({ name: "before-after-demo", version: "0.0.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, "mcp", ontologyDir, "--db", dbFile], stderr: "ignore" }));
const call = async (name, args) => {
  const r = await client.callTool({ name, arguments: args });
  if (r.isError) throw new Error(`${name}: ${r.content[0].text}`);
  return text(r);
};

try {
  // The "before" queries run on a read-only connection too: the CLI's own adapter, as a library.
  const db = await openDb(dbFile);
  const overview = await call("ontology_overview", {});
  const tables = await Promise.all(overview.tables.map((t) => call("get_table", { name: t.name })));
  const relations = [...new Map(tables.flatMap((t) => t.relations).map((r) => [r.id, r])).values()];

  const rows = [];
  for (const [i, q] of QUESTIONS.entries()) {
    line(`━━ ${i + 1}. "${q.ask}" ${"━".repeat(Math.max(0, 70 - q.ask.length))}`);
    line("BEFORE: schema only. The agent writes:");
    for (const l of q.naive.split("\n")) line(`    ${l}`);
    const before = Object.values((await db.query(q.naive))[0])[0];
    line(`  → ${fmt(before)} "baht"`);
    line(`  ✗ wrong: ${q.wrong}`);
    const fan = fanoutProblems(q.naive, { tables: tables.map(({ relations: _r, metrics: _m, entities: _e, ...t }) => t), relations });
    if (fan.length) line(`  ✗ openmeaning validate would refuse this as a metric: ${fan[0]}`);

    line("AFTER: with the OpenMeaning MCP server.");
    const cov = await call("check_answerable", { question: q.ask });
    // Several metrics can match ("hardware revenue" names revenue too); an agent takes the most specific phrase.
    const named = cov.matches.filter((x) => x.kind === "metric").sort((a, b) => b.phrase.length - a.phrase.length);
    const metricId = named[0]?.id;
    line(`  check_answerable → answerable: ${cov.answerable}; governed metrics named: ${named.map((x) => `${x.id} ("${x.phrase}")`).join(", ") || "none"}`);
    if (!metricId) {
      rows.push([q.ask, before, "(no governed metric)"]);
      continue;
    }
    const m = await call("get_metric", { id: metricId });
    line(`  get_metric(${metricId}) → ${m.definition.en}`);
    for (const l of m.sql.split("\n")) line(`    ${l}`);
    const r = await call("run_metric", { id: metricId });
    line(`  run_metric → ${fmt(r.value)} ${r.currency ?? ""}  ✓`);
    rows.push([q.ask, before, r.value]);
    line();
  }

  line("━━ Summary " + "━".repeat(72));
  line(`${"Question".padEnd(42)} ${"Schema only".padStart(18)} ${"With OpenMeaning".padStart(18)}  Off by`);
  for (const [ask, before, after] of rows) {
    const r = typeof after === "number" && after ? before / after : NaN;
    const off = !Number.isFinite(r) ? "" : r >= 1 ? `${fmt(Math.round(r * 10) / 10)}x too high` : `${Math.round((1 - r) * 100)}% too low`;
    line(`${ask.padEnd(42)} ${fmt(before).padStart(18)} ${fmt(after).padStart(18)}  ${off}`);
  }
  line();
  line("Every governed figure above was proven on this database by `openmeaning check` before it was served.");
  await db.close();
} finally {
  await client.close();
}
