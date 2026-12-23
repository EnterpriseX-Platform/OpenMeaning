import { describe, it, expect } from "vitest";
import { coverage, parseOntology, wordCoverage } from "../src/index.js";

const table = (name: string, columns: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) =>
  ({ name, status: "published", columns: columns.map((c) => ({ type: "number", ...c })), ...extra });
const metric = (id: string, label: Record<string, string>, extra: Record<string, unknown> = {}) =>
  ({ id, label, unit: "number", status: "published", sql: "SELECT 1 AS value FROM revenue_monthly", tables: ["revenue_monthly"], ...extra });

/** Names and descriptions as the bench workspaces have them: English table and column names, Thai descriptions. */
const world = (over: Record<string, unknown> = {}) => parseOntology({
  spec: "openmeaning/1", name: "Bench", languages: ["en", "th"], dialect: "duckdb",
  tables: [
    table("blood_monthly", [{ name: "centre_id", type: "text" }, { name: "units_collected" }], { description: { th: "โลหิตที่รับบริจาครายเดือน ตามศูนย์และหมู่โลหิต" } }),
    table("disaster_incidents", [
      { name: "incident_id", type: "text" },
      { name: "households_affected", meaning: { th: "จำนวนครัวเรือนที่ได้รับผลกระทบ" } },
      { name: "relief_note", type: "text", meaning: { th: "บันทึกการอพยพผู้ประสบภัย" }, status: "draft" },
    ], { description: { th: "เหตุภัยพิบัติที่สภากาชาดเข้าช่วยเหลือ รายครั้ง" } }),
    table("channel_fees", [{ name: "channel", type: "text" }, { name: "commission_pct" }], { description: "Fees each sales channel charges" }),
    table("development_plan_projects", [{ name: "project_id", type: "text" }, { name: "budgeted_baht" }], { description: "Projects in the local development plan" }),
    table("revenue_monthly", [{ name: "amount_baht" }], { description: "Revenue by month and source" }),
    table("old_scratch", [{ name: "units_collected" }], { status: "deprecated" }),
  ],
  metrics: [
    metric("approved_total_fy2569", { en: "Total approved, FY2569", th: "วงเงินอนุมัติรวม ปี 2569" }, { aliases: ["อนุมัติเท่าไรปี 2569", "approved budget 2569"] }),
    metric("total_revenue_all_time", { en: "Total sales", th: "ยอดขายรวม" }),
    metric("branch_tonglor_revenue_all_time", { en: "Tonglor branch sales", th: "ยอดขายสาขาทองหล่อ" }),
    metric("amount_at_risk_total", { en: "Total contract value at risk", th: "มูลค่าสัญญาที่เสี่ยงรวม" }, { aliases: ["at risk amount"], excludes: ["Cost overrun amount"] }),
    metric("unreviewed_rate", { en: "Unreviewed rate", th: "อัตราที่ยังไม่ตรวจ" }, { status: "draft" }),
  ],
  ...over,
});

describe("wordCoverage: governed metrics, word by word", () => {
  it("finds a metric whose words the question holds in another order, which the whole-phrase check misses", () => {
    const q = "ปี 2569 วงเงินที่อนุมัติรวมเท่าไร";
    expect(coverage(q, world()).metrics).toEqual([]);
    const c = wordCoverage(q, world());
    expect(c.metrics).toEqual(["approved_total_fy2569"]);
    expect(c.answerable).toBe("yes");
  });

  it("does not name a metric of another fiscal year", () => {
    expect(wordCoverage("ปี 2568 วงเงินที่อนุมัติรวมเท่าไร", world()).metrics).not.toContain("approved_total_fy2569");
  });

  it("ranks by the word score: the one branch asked about before the all-branch total a short alias holds whole", () => {
    const c = wordCoverage("ยอดขายรวมของสาขาทองหล่อเป็นเท่าไร", world());
    expect(c.metrics[0]).toBe("branch_tonglor_revenue_all_time");
    expect(c.metrics).toContain("total_revenue_all_time"); // still a candidate, found by the core
  });

  it("leaves out a metric whose excludes phrase the question holds", () => {
    expect(wordCoverage("What is the at risk amount?", world()).metrics).toEqual(["amount_at_risk_total"]);
    expect(wordCoverage("What is the cost overrun amount at risk?", world()).metrics).toEqual([]);
  });

  it("counts a draft metric only when drafts are asked for", () => {
    const q = "อัตราที่ยังไม่ตรวจเป็นเท่าไร";
    expect(wordCoverage(q, world()).metrics).toEqual([]);
    expect(wordCoverage(q, world(), { includeDrafts: true }).metrics).toEqual(["unreviewed_rate"]);
  });
});

describe("wordCoverage: tables and columns by the words of their names", () => {
  it("names a column whose words are all in the question, in any order and number", () => {
    const q = "How many blood units were collected in FY2569?";
    expect(coverage(q, world()).answerable).toBe("no");
    const c = wordCoverage(q, world());
    expect(c.matches).toContainEqual(expect.objectContaining({ kind: "column", id: "blood_monthly.units_collected" }));
    expect(c.answerable).toBe("partly");
    expect(c.tables).toEqual(["blood_monthly"]); // never the deprecated table with the same column
  });

  it("names a one-word column only when the word is long and the column is not a key", () => {
    expect(wordCoverage("What commission does Shopee charge us, in percent?", world()).tables).toEqual(["channel_fees"]);
    expect(wordCoverage("Which centre is in Chiang Mai?", world()).answerable).toBe("no"); // centre_id is a key
  });

  it("names a table whose name's words are all in the question, period words aside", () => {
    expect(wordCoverage("How many projects are in the local development plan?", world()).tables).toContain("development_plan_projects");
    expect(wordCoverage("Where does our revenue come from?", world()).tables).toEqual(["revenue_monthly"]);
  });
});

describe("wordCoverage: the Thai a table carries, its description and reviewed column meanings", () => {
  it("names a table whose description shares two distinctive words with the question", () => {
    const q = "ปี 2569 เกิดภัยพิบัติที่สภากาชาดเข้าช่วยเหลือกี่ครั้ง";
    expect(coverage(q, world()).answerable).toBe("no");
    expect(wordCoverage(q, world()).tables).toEqual(["disaster_incidents"]);
  });

  it("reads a reviewed column meaning, never a draft one", () => {
    expect(wordCoverage("มีครัวเรือนที่ได้รับผลกระทบกี่ครัวเรือน", world()).tables).toEqual(["disaster_incidents"]);
    expect(wordCoverage("มีการอพยพผู้ประสบภัยกี่คน", world()).tables).toEqual([]);
  });

  it("one shared word is not enough, and a word most tables use is no evidence", () => {
    expect(wordCoverage("ศูนย์ไหนอยู่เชียงใหม่", world()).tables).toEqual([]);
    const common = world({
      tables: ["a", "b", "c", "d"].map((n) => table(`t_${n}`, [{ name: "v" }], { description: `Monthly records of ${n}` })),
      metrics: [],
    });
    expect(wordCoverage("Show the monthly records", common).answerable).toBe("no");
  });
});

describe("wordCoverage: what the core finds stays found", () => {
  it("keeps a coded value the core matched by its label", () => {
    const o = world({ tables: [table("requests_fy2570", [{ name: "status_code", type: "text", values: { A: { en: "Approved", th: "อนุมัติแล้ว" } } }])] });
    expect(wordCoverage("มีคำขอที่อนุมัติแล้วกี่รายการ", o).matches).toContainEqual(expect.objectContaining({ kind: "value", id: "requests_fy2570.status_code=A" }));
  });

  it("finds nothing in a question the ontology has no word for", () => {
    expect(wordCoverage("What was the weather in March?", world())).toMatchObject({ answerable: "no", matches: [], metrics: [], tables: [] });
  });
});
