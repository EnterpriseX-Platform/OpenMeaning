import { openWritableSqlite } from "../../../examples/lib/sqlite-writer.mjs";
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { Ontology } from "@open-meaning/core";
import { openDb } from "../src/db/index.js";
import { draftOntology } from "../src/draft.js";
import { loadOntology, newManifest, toYaml } from "../src/files.js";
import type { Generate, GenerateRequest } from "../src/model.js";
import { exampleDb, tempDir } from "./helpers.js";

/** A model that answers from a script, and records what it was shown. */
function scriptedModel(): { generate: Generate; prompts: string[] } {
  const prompts: string[] = [];
  const generate = (async (req: GenerateRequest<unknown>) => {
    prompts.push(req.prompt);
    const ask = JSON.parse(req.prompt);
    let answer: unknown;
    if (req.name === "table_description") {
      const t = ask.table as string;
      answer = {
        description: { en: `About ${t}`, th: `เกี่ยวกับ ${t}`, fr: "ignoré" },
        columns: ask.columns.map((c: { name: string }) => ({
          name: c.name,
          meaning: { en: `${c.name} meaning`, th: `ความหมาย ${c.name}` },
          ...(c.name === "budget_class" ? { values: [{ code: "INV", label: { en: "Investment", th: "งบลงทุน" } }, { code: "ZZZ", label: { en: "Made up" } }] } : {}),
          ...(c.name === "requested_thb" ? { format: "currency", unit: "THB" } : {}),
          // Not a fraction: the engine must not keep "percent" on it.
          ...(c.name === "approved_thb" ? { format: "percent" } : {}),
        })),
        entity:
          t === "agencies"
            ? { id: "Agency", label: { en: "Agency", th: "หน่วยงาน" }, key: ["agency_code"], labelColumn: "name_en" }
            : t === "disbursements"
              ? // request_id repeats in disbursements: not a key.
                { id: "payment", label: { en: "Payment" }, key: ["request_id"] }
              : t === "provinces"
                ? { id: "province", label: { en: "Province" }, key: ["no_such_column"] }
                : null,
      };
    } else if (req.name === "relations") {
      answer = {
        relations: [
          { fromTable: "disbursements", fromColumns: ["request_id"], toTable: "budget_requests", toColumns: ["request_id"], label: { en: "paid against" } },
          // Same values never meet: must be dropped.
          { fromTable: "budget_requests", fromColumns: ["project_name"], toTable: "agencies", toColumns: ["name_th"] },
          { fromTable: "budget_requests", fromColumns: ["agency_code"], toTable: "nowhere", toColumns: ["id"] },
        ],
      };
    } else if (req.name === "metrics") {
      answer = {
        metrics: [
          { id: "total_requested", label: { en: "Total requested", th: "วงเงินที่ขอรวม" }, definition: { en: "Sum asked" }, unit: "currency", currency: "thb", sql: "SELECT SUM(requested_thb) AS value FROM budget_requests;", tables: ["budget_requests"] },
          { id: "wipe", label: { en: "Wipe" }, definition: { en: "x" }, unit: "number", sql: "DELETE FROM budget_requests", tables: ["budget_requests"] },
          { id: "broken", label: { en: "Broken" }, definition: { en: "x" }, unit: "number", sql: "SELECT SUM(no_such) AS value FROM budget_requests", tables: ["budget_requests"] },
          { id: "rate_as_percent", label: { en: "Rate" }, definition: { en: "x" }, unit: "percent", sql: "SELECT 100.0 * SUM(approved_thb) / SUM(requested_thb) AS value FROM budget_requests", tables: ["budget_requests"] },
          { id: "many_rows", label: { en: "Per class" }, definition: { en: "x" }, unit: "currency", sql: "SELECT SUM(requested_thb) AS value FROM budget_requests GROUP BY budget_class", tables: ["budget_requests"] },
          // Counts each request's approved amount once per disbursement: dropped by rule though it runs.
          { id: "disbursement_rate", label: { en: "Disbursement rate" }, definition: { en: "x" }, unit: "percent", sql: "SELECT SUM(d.amount_thb) / NULLIF(SUM(b.approved_thb), 0) AS value FROM disbursements d JOIN budget_requests b ON d.request_id = b.request_id WHERE b.status = 'approved'", tables: ["disbursements", "budget_requests"] },
          { id: "approval_rate", label: { en: "Approval rate" }, definition: { en: "x" }, unit: "percent", sql: "SELECT SUM(approved_thb) * 1.0 / NULLIF(SUM(requested_thb), 0) AS value FROM budget_requests WHERE status <> 'pending'", tables: ["budget_requests"] },
        ],
      };
    } else throw new Error(`unexpected request ${req.name}`);
    const parsed = req.schema.safeParse(answer);
    if (!parsed.success) throw new Error(`scripted answer for ${req.name} does not fit: ${parsed.error.message}`);
    return parsed.data;
  }) as Generate;
  return { generate, prompts };
}

const empty = (languages: string[]) => Ontology.parse({ ...newManifest("test", languages, "sqlite") });

describe("draft", () => {
  it("keeps only what the data supports", async () => {
    const db = await openDb(exampleDb());
    const dir = path.join(tempDir(), "ontology");
    const model = scriptedModel();
    try {
      const r = await draftOntology(db, model.generate, empty(["en", "th"]), { dir, languages: ["en", "th"], maxTables: 50, samples: 20, maxMetrics: 10, concurrency: 2, dryRun: false, now: () => "2026-12-15T00:00:00.000Z" });

      expect(r.tables.drafted.sort()).toEqual(["agencies", "budget_requests", "budget_requests_fy2568", "disbursements", "provinces"]);
      expect(r.entities.kept).toEqual(["agency"]);
      expect(r.entities.dropped.map((d) => d.item).sort()).toEqual(["payment", "province"]);
      expect(r.relations.kept).toEqual(expect.arrayContaining(["disbursements(request_id)->budget_requests(request_id)", "budget_requests(agency_code)->agencies(agency_code)"]));
      expect(r.relations.kept.some((k) => k.includes("project_name"))).toBe(false);
      expect(r.relations.dropped.map((d) => d.item).join(" ")).toContain("nowhere");
      expect(r.metrics.kept.map((m) => m.id).sort()).toEqual(["approval_rate", "total_requested"]);
      const dropped = Object.fromEntries(r.metrics.dropped.map((d) => [d.item, d.reason]));
      expect(Object.keys(dropped).sort()).toEqual(["broken", "disbursement_rate", "many_rows", "rate_as_percent", "wipe"]);
      expect(dropped.disbursement_rate).toContain("join fan-out");
      expect(r.families).toEqual([{ id: "budget_requests", members: expect.arrayContaining(["budget_requests (current)", "budget_requests_fy2568 (FY2568)"]) }]);

      // What was written is a loadable, draft-only ontology.
      writeFileSync(path.join(dir, "openmeaning.yaml"), toYaml(newManifest("test", ["en", "th"], "sqlite")));
      const { ontology } = await loadOntology(dir);
      expect(ontology.tables.every((t) => t.status === "draft" && t.source === "suggested")).toBe(true);
      const req = ontology.tables.find((t) => t.name === "budget_requests")!;
      expect(req.description).toEqual({ en: "About budget_requests", th: "เกี่ยวกับ budget_requests" });
      const cls = req.columns.find((c) => c.name === "budget_class")!;
      expect(Object.keys(cls.values ?? {})).toEqual(["INV"]);
      expect(req.columns.find((c) => c.name === "approved_thb")?.format).toBeUndefined();
      expect(req.columns.find((c) => c.name === "requested_thb")?.format).toBe("currency");
      expect(req.family).toEqual({ id: "budget_requests", period: "current" });
      const metric = ontology.metrics.find((m) => m.id === "total_requested")!;
      expect(metric.sql.endsWith(";")).toBe(false);
      expect(metric.currency).toBe("THB");
      expect(metric.evidence).toEqual({ checkedAt: "2026-12-15T00:00:00.000Z", value: 2509500000 });
    } finally {
      await db.close();
    }
  });

  it("never overwrites what a person wrote, and a dry run writes nothing", async () => {
    const db = await openDb(exampleDb());
    const dir = path.join(tempDir(), "ontology");
    mkdirSync(path.join(dir, "tables"), { recursive: true });
    const mine = "name: agencies\ndescription: Written by a person.\ncolumns: []\nstatus: published\n";
    writeFileSync(path.join(dir, "tables", "agencies.yaml"), mine);
    try {
      const existing = Ontology.parse({ ...newManifest("test", ["en"], "sqlite"), tables: [{ name: "agencies", description: "Written by a person.", status: "published" }] });
      const dry = await draftOntology(db, scriptedModel().generate, existing, { dir, languages: ["en"], maxTables: 50, samples: 20, maxMetrics: 0, concurrency: 1, dryRun: true });
      expect(dry.tables.skippedExisting).toEqual(["agencies"]);
      expect(readdirSync(path.join(dir, "tables"))).toEqual(["agencies.yaml"]);
      await draftOntology(db, scriptedModel().generate, existing, { dir, languages: ["en"], maxTables: 50, samples: 20, maxMetrics: 0, concurrency: 1, dryRun: false });
      expect(readFileSync(path.join(dir, "tables", "agencies.yaml"), "utf8")).toBe(mine);
    } finally {
      await db.close();
    }
  });

  it("sends no values with --samples 0, and never a sensitive column's values", async () => {
    const db = await openDb(exampleDb());
    try {
      const quiet = scriptedModel();
      await draftOntology(db, quiet.generate, empty(["en"]), { dir: tempDir(), languages: ["en"], tables: ["provinces"], maxTables: 50, samples: 0, maxMetrics: 0, concurrency: 1, dryRun: true });
      const shown = JSON.parse(quiet.prompts[0]!);
      expect(shown.columns.every((c: Record<string, unknown>) => c.min === undefined && c.mostCommon === undefined)).toBe(true);
      expect(quiet.prompts.join(" ")).not.toContain("Bangkok");

      const normal = scriptedModel();
      await draftOntology(db, normal.generate, empty(["en"]), { dir: tempDir(), languages: ["en"], tables: ["provinces"], maxTables: 50, samples: 20, maxMetrics: 0, concurrency: 1, dryRun: true });
      expect(normal.prompts.join(" ")).toContain("NE");
    } finally {
      await db.close();
    }

    const file = path.join(tempDir(), "people.db");
    const w = await openWritableSqlite(file);
    w.exec("CREATE TABLE contacts (id INTEGER PRIMARY KEY, contact_email TEXT, เบอร์โทรศัพท์ TEXT, team TEXT)");
    w.prepare("INSERT INTO contacts VALUES (1, 'somchai@example.com', '0812345678', 'audit'), (2, 'malee@example.com', '0898765432', 'audit')").run();
    w.close();
    const people = await openDb(file);
    try {
      const m = scriptedModel();
      await draftOntology(people, m.generate, empty(["en"]), { dir: tempDir(), languages: ["en"], maxTables: 50, samples: 20, maxMetrics: 0, concurrency: 1, dryRun: true });
      const sent = m.prompts.join(" ");
      expect(sent).not.toContain("example.com");
      expect(sent).not.toContain("081");
      expect(sent).toContain("audit");
    } finally {
      await people.close();
    }
  });
});
