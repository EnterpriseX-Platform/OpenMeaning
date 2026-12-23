import { describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { coverage } from "@open-meaning/core";
import { openDb } from "../src/db/index.js";
import { loadOntology } from "../src/files.js";
import { buildTools, cachedLoader } from "../src/mcp.js";
import { CLI, exampleDb, exampleOntology } from "./helpers.js";

const tool = (tools: ReturnType<typeof buildTools>, name: string) => {
  const t = tools.find((x) => x.name === name);
  if (!t) throw new Error(`no tool ${name}`);
  return t;
};

describe("MCP tools", () => {
  it("answer from published definitions only, unless drafts are asked for", async () => {
    const dir = exampleOntology();
    const file = path.join(dir, "metrics", "disbursement_rate.yaml");
    writeFileSync(file, readFileSync(file, "utf8").replace("status: published", "status: draft"));
    const published = buildTools(cachedLoader(dir, 0), { includeDrafts: false });
    const overview = (await tool(published, "ontology_overview").run({})) as { metrics: Array<{ id: string }> };
    expect(overview.metrics.map((m) => m.id)).not.toContain("disbursement_rate");
    await expect(tool(published, "get_metric").run({ id: "disbursement_rate" })).rejects.toThrow(/no metric/);

    const withDrafts = buildTools(cachedLoader(dir, 0), { includeDrafts: true });
    expect(await tool(withDrafts, "get_metric").run({ id: "disbursement_rate" })).toMatchObject({ id: "disbursement_rate", unit: "percent" });
  });

  it("route a Thai question to its governed metric, and say no when nothing covers it", async () => {
    const tools = buildTools(cachedLoader(exampleOntology(), 0), { includeDrafts: false });
    const yes = (await tool(tools, "check_answerable").run({ question: "อัตราการเบิกจ่ายปีนี้เท่าไร" })) as { answerable: string; metrics: string[] };
    expect(yes.answerable).toBe("yes");
    expect(yes.metrics).toEqual(["disbursement_rate"]);
    const no = (await tool(tools, "check_answerable").run({ question: "How many employees work remotely?" })) as { answerable: string };
    expect(no.answerable).toBe("no");
  });

  it("route a question that holds a metric's words in another order, which the whole-phrase check misses", async () => {
    const dir = exampleOntology();
    const tools = buildTools(cachedLoader(dir, 0), { includeDrafts: false });
    const question = "How much has been paid out as a share?"; // the alias is "paid out share"
    expect(coverage(question, (await loadOntology(dir)).ontology).metrics).toEqual([]);
    const r = (await tool(tools, "check_answerable").run({ question })) as { answerable: string; metrics: string[] };
    expect(r.answerable).toBe("yes");
    expect(r.metrics).toEqual(["disbursement_rate"]);
  });

  it("find a join path through checked relations", async () => {
    const tools = buildTools(cachedLoader(exampleOntology(), 0), { includeDrafts: false });
    const r = (await tool(tools, "find_join_path").run({ from_table: "disbursements", to_table: "provinces" })) as { found: boolean; steps: unknown[]; sql: string };
    expect(r.found).toBe(true);
    expect(r.steps).toHaveLength(3);
    expect(r.sql).toContain("JOIN");
    expect(r.sql).toContain("provinces");
  });

  it("run a governed metric read-only", async () => {
    const db = await openDb(exampleDb());
    try {
      const tools = buildTools(cachedLoader(exampleOntology(), 0), { includeDrafts: false, db });
      expect(await tool(tools, "run_metric").run({ id: "request_count" })).toMatchObject({ id: "request_count", value: 420, unit: "count" });
    } finally {
      await db.close();
    }
  });

  it("serve over stdio to a real MCP client", async () => {
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, "mcp", exampleOntology(), "--db", exampleDb()], stderr: "ignore" }));
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(["check_answerable", "find_join_path", "get_entity", "get_metric", "get_table", "ontology_overview", "run_metric", "search_terms"]);
      const res = (await client.callTool({ name: "run_metric", arguments: { id: "total_requested" } })) as { content: Array<{ text: string }> };
      expect(JSON.parse(res.content[0]!.text)).toMatchObject({ value: 2509500000, currency: "THB" });
      const bad = (await client.callTool({ name: "get_metric", arguments: { id: "nope" } })) as { isError?: boolean };
      expect(bad.isError).toBe(true);
    } finally {
      await client.close();
    }
  });
});
