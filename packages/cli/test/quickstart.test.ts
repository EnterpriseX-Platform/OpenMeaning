import { describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { CLI, ROOT, tempDir } from "./helpers.js";

const QS = path.join(ROOT, "examples", "quickstart");
const run = (...args: string[]) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, OPENMEANING_DB: "" } });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const node = (script: string, ...args: string[]) => execFileSync(process.execPath, [path.join(QS, script), ...args], { encoding: "utf8" });

describe("the quickstart", () => {
  const dir = tempDir();
  const db = path.join(dir, "sales.db");
  node("make-db.mjs", db);

  it("has an ontology that validates and holds on the sample data", () => {
    expect(run("validate", path.join(QS, "ontology")).code).toBe(0);
    const r = run("check", path.join(QS, "ontology"), "--db", db);
    expect(r.out).toContain("15 passed, 0 errors, 0 warnings");
    expect(r.code).toBe(0);
  });

  it("is deterministic: the figures the docs quote are the figures the data gives", () => {
    const r = run("check", path.join(QS, "ontology"), "--db", db, "--json");
    const values = Object.fromEntries(JSON.parse(r.out).passed.filter((p: { path: string }) => p.path.startsWith("metrics/")).map((p: { path: string; detail: string }) => [p.path, p.detail]));
    expect(values["metrics/revenue_thb"]).toBe("value 68666054");
    expect(values["metrics/hardware_revenue_thb"]).toBe("value 34545501");
    expect(values["metrics/collected_thb"]).toBe("value 55235111");
  });

  it("drafts a skeleton offline, with no model, and the skeleton checks", () => {
    const ont = path.join(tempDir(), "ontology");
    const d = run("draft", ont, "--db", db, "--offline", "--name", "sales");
    expect(d.code).toBe(0);
    expect(d.out).toContain("4 described");
    expect(d.out).toContain("Relations: 3 kept");
    expect(run("validate", ont).code).toBe(0);
    expect(run("check", ont, "--db", db).code).toBe(0);
    // Drafts are not served; a draft that fails is only a warning until a person publishes it.
    expect(run("check", ont, "--db", db, "--strict").code).toBe(0);
  });

  it("catches both drifts the docs show", () => {
    for (const kind of ["duplicate", "rename"]) {
      const drifted = path.join(dir, `${kind}.db`);
      node("drift.mjs", kind, drifted);
      const r = run("check", path.join(QS, "ontology"), "--db", drifted);
      expect(r.code, kind).toBe(1);
    }
    expect(run("check", path.join(QS, "ontology"), "--db", path.join(dir, "duplicate.db")).out).toContain("key_not_unique");
    expect(run("check", path.join(QS, "ontology"), "--db", path.join(dir, "rename.db")).out).toContain("missing_column");
  });

  it("runs the before/after demo through the real MCP server", () => {
    const out = node("before-after.mjs", "--db", db);
    expect(out).toContain("run_metric → 68,666,054 THB");
    expect(out).toContain("run_metric → 34,545,501 THB");
    expect(out).toContain("run_metric → 55,235,111 THB");
    expect(out).toContain("join fan-out");
  });
});
