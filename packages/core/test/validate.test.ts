import { describe, expect, it } from "vitest";
import { parseOntology, validateOntology } from "../src/index.js";
import { sample } from "./fixture.js";

describe("validateOntology", () => {
  it("passes the sample", () => {
    expect(validateOntology(sample()).filter((i) => i.level === "error")).toEqual([]);
  });

  it("finds broken references, unsafe SQL and duplicates", () => {
    const o = sample();
    o.entities.push({ ...o.entities[0]!, id: "agency" });
    o.entities.push({ id: "ghost", label: "Ghost", table: "nowhere", key: ["id"], status: "draft", source: "defined", version: 1 });
    o.relations.push({ from: { table: "budget_requests", columns: ["agency_code", "amount"] }, to: { table: "agencies", columns: ["nope"] }, cardinality: "many_to_one", status: "draft", source: "defined" });
    o.metrics.push({ ...o.metrics[0]!, id: "bad", sql: "DELETE FROM budget_requests" });
    const codes = validateOntology(o).filter((i) => i.level === "error").map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(["duplicate_entity", "unknown_table", "column_count", "unknown_column", "unsafe_sql"]));
  });

  it("warns on published text missing a language, percent targets above 1 and tables a query does not read", () => {
    const o = sample();
    o.metrics[1]!.target = 80;
    o.metrics[0]!.label = "Total requested";
    o.metrics[0]!.tables = ["budget_requests", "agencies"];
    const warnings = validateOntology(o).filter((i) => i.level === "warning").map((i) => `${i.code}@${i.path}`);
    expect(warnings).toEqual(expect.arrayContaining(["percent_target@metrics/approval_rate", "missing_language@metrics/total_requested", "table_not_in_sql@metrics/total_requested"]));
  });

  it("rejects malformed files at parse time", () => {
    expect(() => parseOntology({ spec: "openmeaning/1", name: "x", metrics: [{ id: "Bad Id", label: "x", unit: "count", sql: "SELECT 1 AS value", tables: ["t"] }] })).toThrow();
    expect(() => parseOntology({ spec: "openmeaning/1", name: "x", tables: [{ name: "t", colums: [] }] })).toThrow();
  });
});
