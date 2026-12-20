import { describe, expect, it } from "vitest";
import { fromOssie, toOssie, type OssieDocument } from "../src/index.js";
import { sample } from "./fixture.js";

describe("Ossie", () => {
  it("exports portable parts and round-trips exactly through the OPENMEANING extension", () => {
    const o = sample();
    o.metrics.push({ ...o.metrics[0]!, id: "approved_amount", sql: "SELECT SUM(amount) AS value FROM budget_requests WHERE status = 'approved'" });
    const doc = toOssie(o);
    expect(doc.version).toBe("0.3.0.dev0");
    expect(doc.datasets.map((d) => d.name)).toEqual(["agencies", "budget_requests"]);
    expect(doc.datasets[0]!.primary_key).toEqual(["agency_code"]);
    expect(doc.relationships).toEqual([
      expect.objectContaining({ from: "budget_requests", to: "agencies", from_columns: ["agency_code"], to_columns: ["agency_code"], cardinality: "ManyToOne" }),
    ]);
    // one aggregate over one table is portable; a query with a WHERE travels only as a dialect-specific scalar query
    expect(doc.datasets[1]!.metrics!.map((m) => [m.name, m.expression.sql])).toEqual([
      ["total_requested", "SUM(amount)"],
      ["approval_rate", "AVG(CASE WHEN status = 'approved' THEN 1.0 ELSE 0 END)"],
    ]);
    expect(doc.metrics).toEqual([
      expect.objectContaining({ name: "approved_amount", expression: { nonportable_dialects: [{ dialect: "SQLITE", expression: "(SELECT SUM(amount) AS value FROM budget_requests WHERE status = 'approved')" }] } }),
    ]);
    const back = fromOssie(JSON.parse(JSON.stringify(doc)));
    expect(back.exact).toBe(true);
    expect(back.ontology).toEqual(o);
  });

  it("imports a foreign document as drafts and reports what it can't carry", () => {
    const doc: OssieDocument = {
      version: "0.3.0.dev0",
      name: "retail",
      datasets: [
        {
          name: "orders",
          source: { kind: "table", identifier: ["sales", "orders"] },
          primary_key: ["order_id"],
          ai_context: { synonyms: ["purchases"] },
          fields: [
            { name: "order_id", expression: { sql: "order_id" }, datatype: "Integer" },
            { name: "order_date", expression: { sql: "o_date" }, datatype: "Date", dimension: { is_time: true } },
            { name: "net", expression: { sql: "gross - discount" }, datatype: "Decimal" },
          ],
          metrics: [{ name: "order_count", expression: { sql: "COUNT(order_id)" }, datatype: "Integer" }],
        },
        { name: "q", source: "SELECT * FROM x" },
      ],
      metrics: [{ name: "aov", expression: { sql: "orders.revenue / orders.order_count" } }],
    };
    const r = fromOssie(doc, { dialect: "postgres" });
    expect(r.exact).toBe(false);
    expect(r.ontology.tables[0]).toMatchObject({ name: "sales.orders", status: "draft", source: "imported" });
    expect(r.ontology.tables[0]!.columns.map((c) => c.name)).toEqual(["order_id", "o_date"]);
    expect(r.ontology.entities[0]).toMatchObject({ id: "orders", table: "sales.orders", key: ["order_id"], aliases: ["purchases"] });
    expect(r.ontology.metrics[0]).toMatchObject({ id: "order_count", unit: "count", sql: 'SELECT COUNT(order_id) AS value FROM "sales"."orders"' });
    expect(r.warnings.join("\n")).toMatch(/computed field[\s\S]*source is a query[\s\S]*model-wide metric/);
  });
});
