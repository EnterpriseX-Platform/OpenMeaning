import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CLI, EXAMPLE, exampleDb, exampleOntology, tempDir } from "./helpers.js";

const run = (...args: string[]) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, OPENMEANING_DB: "" } });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

describe("the openmeaning command", () => {
  it("exits 0 on a good ontology, 1 when it has errors, 2 when it cannot run", () => {
    expect(run("validate", path.join(EXAMPLE, "ontology")).code).toBe(0);
    const dir = exampleOntology();
    const file = path.join(dir, "metrics", "request_count.yaml");
    writeFileSync(file, readFileSync(file, "utf8").replace("SELECT COUNT(*) AS value FROM budget_requests", "DELETE FROM budget_requests"));
    const bad = run("validate", dir);
    expect(bad.code).toBe(1);
    expect(bad.out).toContain("[unsafe_sql]");
    expect(run("frobnicate").code).toBe(2);
    expect(run("check", dir).err).toContain("--db");
    expect(run("validate", path.join(tempDir(), "nothing-here")).code).toBe(1);
  });

  it("starts a folder without overwriting one", () => {
    const dir = path.join(tempDir(), "ontology");
    expect(run("init", dir, "--name", "shop", "--languages", "en,th", "--dialect", "postgres").out).toContain("Created");
    expect(readFileSync(path.join(dir, "openmeaning.yaml"), "utf8")).toContain("dialect: postgres");
    expect(run("init", dir, "--name", "other").out).toContain("already exists");
    expect(readFileSync(path.join(dir, "openmeaning.yaml"), "utf8")).toContain("name: shop");
  });

  it("turns an exported bundle back into the same folder, and an Ossie file into one that checks", () => {
    const tmp = tempDir();
    const bundle = run("export", path.join(EXAMPLE, "ontology")).out;
    writeFileSync(path.join(tmp, "bundle.json"), bundle);
    expect(run("import", path.join(tmp, "bundle.json"), path.join(tmp, "restored")).code).toBe(0);
    expect(run("export", path.join(tmp, "restored")).out).toBe(bundle);

    expect(run("export", path.join(EXAMPLE, "ontology"), "--format", "ossie", "--out", path.join(tmp, "model.yaml")).code).toBe(0);
    expect(run("import", path.join(tmp, "model.yaml"), path.join(tmp, "from-ossie"), "--format", "ossie").code).toBe(0);
    const checked = run("check", path.join(tmp, "from-ossie"), "--db", exampleDb());
    expect(checked.code).toBe(0);
    expect(checked.out).toContain("17 passed, 0 errors");
  });
});
