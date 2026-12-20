import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
export const EXAMPLE = path.join(ROOT, "examples", "thai-budget");
export const CLI = path.join(ROOT, "packages", "cli", "dist", "index.js");

export function tempDir(prefix = "openmeaning-"): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** A fresh copy of the fictional example database. */
export function exampleDb(dir = tempDir()): string {
  const file = path.join(dir, "budget.db");
  execFileSync(process.execPath, [path.join(EXAMPLE, "make-db.mjs"), file], { stdio: "ignore" });
  return file;
}

/** A writable copy of the example's published ontology. */
export function exampleOntology(dir = tempDir()): string {
  const target = path.join(dir, "ontology");
  cpSync(path.join(EXAMPLE, "ontology"), target, { recursive: true });
  return target;
}
