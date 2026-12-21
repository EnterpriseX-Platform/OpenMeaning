#!/usr/bin/env node
/**
 * openmeaning: draft, check, validate, convert and serve an OpenMeaning ontology.
 * Exit codes: 0 fine, 1 the ontology has errors (validate / check), 2 the command could not run.
 */
import { promises as fs, readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { parse as parseYaml } from "yaml";
import { Ontology, compileRelease, fromOssie, toOssie, validateOntology, type DialectT, type Issue, type OntologyT } from "@open-meaning/core";
import { openDb, redact } from "./db/index.js";
import { OntologyFileError, appendRelations, loadOntology, newManifest, toYaml, writeDocument, writeEntity, writeManifest, writeMetric, writeObject, writeTable, MANIFEST_FILE } from "./files.js";
import { draftOntology, offlineModel } from "./draft.js";
import { checkOntology } from "./check.js";
import { modelConfig, openAiCompatible } from "./model.js";
import { buildTools, cachedLoader, serveStdio } from "./mcp.js";

const VERSION = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;

const HELP = `openmeaning ${VERSION}: what your data means, checked against the data.

Usage
  openmeaning init [dir]       --name <name> [--languages en,th] [--dialect postgres|sqlite|…]
  openmeaning draft [dir]      --db <url> --model <name> [options]   draft from a database
  openmeaning draft [dir]      --db <url> --offline                  no model: tables, keys and joins only
  openmeaning check [dir]      --db <url> [--strict] [--update-evidence]   prove it against the data
  openmeaning validate [dir]   offline checks: references, read-only SQL, languages
  openmeaning release [dir]    --version <n> [--out file] [--include-drafts]   compile objects for a runtime
  openmeaning export [dir]     --format json|ossie [--out file] [--lang en]
  openmeaning import <file> [dir]   --format json|ossie [--dialect postgres]   files that exist are kept
  openmeaning mcp [dir]        [--db <url>] [--include-drafts]   serve it to agents over MCP (stdio)

[dir] is the ontology folder (default: ./ontology).
--db takes postgres://… or a SQLite file; OPENMEANING_DB works too, and keeps a password out of your shell history.
Connect as a database user that can only read. Every query is also checked and run read-only.

draft options
  --offline              no model and no key: draft tables, entities (primary keys) and joins, each checked
  --model <name>         or OPENMEANING_MODEL. Any OpenAI-compatible host:
  --base-url <url>       or OPENMEANING_BASE_URL (default https://api.openai.com/v1); key in OPENMEANING_API_KEY
  --no-thinking          ask a thinking model (Qwen on vLLM…) to answer without thinking first
  --languages en,th      languages to write every text in (default: the manifest's, else en)
  --tables a,b*          only these tables (* matches anything); --exclude tmp_*,*_bak
  --schema s1,s2         Postgres schemas to read (default: all but the system ones)
  --samples <n>          most common values shown per low-cardinality column (default 20; 0 sends no values)
  --metrics <n>          metrics to propose (default 10; 0 for none)
  --max-tables <n>       default 50     --concurrency <n>  default 3     --dry-run   write nothing
What the model sees: table and column names, types, counts and, unless --samples 0, ranges and common values.
Columns whose names suggest personal or secret data never have values sent.
`;

class UsageError extends Error {}

const list = (s: unknown) => (typeof s === "string" && s.trim() ? s.split(",").map((x) => x.trim()).filter(Boolean) : undefined);
const int = (s: unknown, d: number) => {
  if (s === undefined) return d;
  const n = Number(s);
  if (!Number.isInteger(n) || n < 0) throw new UsageError(`expected a whole number, got "${s}"`);
  return n;
};
const out = (s: string) => process.stdout.write(s + "\n");
const err = (s: string) => process.stderr.write(s + "\n");

function printIssues(issues: Issue[]) {
  for (const i of issues) out(`${i.level === "error" ? "✗ error  " : "! warning"}  ${i.path}  ${i.message}  [${i.code}]`);
}

function dbTarget(v: unknown): string {
  const t = (typeof v === "string" && v) || process.env.OPENMEANING_DB;
  if (!t) throw new UsageError("say which database: --db <url> or OPENMEANING_DB");
  return t;
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
    out(HELP);
    return 0;
  }
  if (cmd === "--version" || cmd === "-v" || cmd === "version") {
    out(VERSION);
    return 0;
  }

  switch (cmd) {
    case "init": {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { name: { type: "string" }, languages: { type: "string" }, dialect: { type: "string" } } });
      const dir = positionals[0] ?? "ontology";
      const name = values.name ?? path.basename(path.resolve(dir, "..")) ?? "ontology";
      const r = await writeManifest(dir, newManifest(name, list(values.languages) ?? ["en"], (values.dialect ?? "other") as DialectT));
      out(r === "written" ? `Created ${path.join(dir, MANIFEST_FILE)}.` : `${path.join(dir, MANIFEST_FILE)} already exists; left as it is.`);
      return 0;
    }

    case "validate": {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { json: { type: "boolean" } } });
      const { ontology } = await loadOntology(positionals[0] ?? "ontology");
      const issues = validateOntology(ontology);
      if (values.json) out(JSON.stringify({ issues }, null, 2));
      else {
        printIssues(issues);
        out(`${ontology.tables.length} tables, ${ontology.entities.length} entities, ${ontology.relations.length} relations, ${ontology.metrics.length} metrics, ${ontology.objects.length} objects, ${ontology.documents.length} document types: ${issues.filter((i) => i.level === "error").length} errors, ${issues.filter((i) => i.level === "warning").length} warnings.`);
      }
      return issues.some((i) => i.level === "error") ? 1 : 0;
    }

    case "check": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { db: { type: "string" }, strict: { type: "boolean" }, "update-evidence": { type: "boolean" }, json: { type: "boolean" }, schema: { type: "string" }, timeout: { type: "string" } },
      });
      const dir = positionals[0] ?? "ontology";
      const { ontology, located } = await loadOntology(dir);
      const target = dbTarget(values.db);
      const db = await openDb(target, { timeoutMs: int(values.timeout, 30) * 1000, ...(list(values.schema) ? { schemas: list(values.schema)! } : {}) });
      try {
        const r = await checkOntology(db, ontology, { strict: !!values.strict, updateEvidence: !!values["update-evidence"], dir, located });
        if (values.json) out(JSON.stringify(r, null, 2));
        else {
          out(`Checking ${dir} against ${db.label}`);
          for (const p of r.passed) out(`✓ ${p.path}  ${p.detail}`);
          printIssues(r.issues);
          out(`${r.counts.passed} passed, ${r.counts.errors} errors, ${r.counts.warnings} warnings.`);
        }
        return r.counts.errors ? 1 : 0;
      } finally {
        await db.close();
      }
    }

    case "draft": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          db: { type: "string" },
          model: { type: "string" },
          "base-url": { type: "string" },
          "no-thinking": { type: "boolean" },
          languages: { type: "string" },
          tables: { type: "string" },
          exclude: { type: "string" },
          schema: { type: "string" },
          samples: { type: "string" },
          metrics: { type: "string" },
          "max-tables": { type: "string" },
          concurrency: { type: "string" },
          "max-tokens": { type: "string" },
          timeout: { type: "string" },
          "dry-run": { type: "boolean" },
          offline: { type: "boolean" },
          json: { type: "boolean" },
          name: { type: "string" },
        },
      });
      const dir = positionals[0] ?? "ontology";
      const offline = !!values.offline;
      const cfg = offline ? undefined : modelConfig({
        ...(values["base-url"] ? { baseUrl: values["base-url"] } : {}),
        ...(values.model ? { model: values.model } : {}),
        ...(values["no-thinking"] ? { noThinking: true } : {}),
        ...(values["max-tokens"] ? { maxTokens: int(values["max-tokens"], 8000) } : {}),
      });
      const target = dbTarget(values.db);
      const db = await openDb(target, { timeoutMs: int(values.timeout, 60) * 1000, ...(list(values.schema) ? { schemas: list(values.schema)! } : {}) });
      try {
        let existing: OntologyT;
        const manifestPath = path.join(dir, MANIFEST_FILE);
        const hasManifest = await fs.access(manifestPath).then(() => true, () => false);
        if (hasManifest) existing = (await loadOntology(dir)).ontology;
        else {
          const m = newManifest(values.name ?? path.basename(path.resolve(dir, "..")), list(values.languages) ?? ["en"], db.dialect);
          if (!values["dry-run"]) await writeManifest(dir, m);
          existing = Ontology.parse({ ...m });
        }
        const languages = list(values.languages) ?? existing.languages;
        const { generate, usage } = cfg ? openAiCompatible(cfg) : { generate: offlineModel(languages), usage: { calls: 0, inputTokens: 0, outputTokens: 0 } };
        const log = (s: string) => err(s);
        const how = cfg ? `with ${cfg.model} at ${new URL(cfg.baseUrl).host}` : "offline (no model: keys and joins only, checked on the data)";
        log(`Drafting from ${redact(db.label)} ${how}, in ${languages.join(", ")}${values["dry-run"] ? " (dry run: nothing is written)" : ""}.`);
        const report = await draftOntology(db, generate, existing, {
          dir,
          languages,
          ...(list(values.tables) ? { tables: list(values.tables)! } : {}),
          ...(list(values.exclude) ? { exclude: list(values.exclude)! } : {}),
          maxTables: int(values["max-tables"], 50),
          samples: int(values.samples, 20),
          maxMetrics: offline ? 0 : int(values.metrics, 10),
          concurrency: Math.max(1, int(values.concurrency, 3)),
          dryRun: !!values["dry-run"],
          log,
        });
        if (values.json) out(JSON.stringify({ ...report, usage }, null, 2));
        else {
          out(`Tables: ${report.tables.drafted.length} described${report.tables.skippedExisting.length ? `, ${report.tables.skippedExisting.length} already in the ontology` : ""}.`);
          for (const f of report.tables.failed) out(`  ✗ ${f.item}: ${f.reason}`);
          out(`Entities: ${report.entities.kept.length} kept, ${report.entities.dropped.length} dropped.`);
          for (const d of report.entities.dropped) out(`  ✗ ${d.item}: ${d.reason}`);
          out(`Relations: ${report.relations.kept.length} kept, ${report.relations.dropped.length} dropped.`);
          for (const k of report.relations.kept) out(`  ✓ ${k}`);
          for (const d of report.relations.dropped) out(`  ✗ ${d.item}: ${d.reason}`);
          out(`Metrics: ${report.metrics.kept.length} kept, ${report.metrics.dropped.length} dropped.`);
          for (const k of report.metrics.kept) out(`  ✓ ${k.id} = ${k.value}`);
          for (const d of report.metrics.dropped) out(`  ✗ ${d.item}: ${d.reason}`);
          for (const f of report.families) out(`Family ${f.id}: ${f.members.join(", ")}`);
          if (cfg) out(`Model: ${usage.calls} calls, ${usage.inputTokens} input and ${usage.outputTokens} output tokens.`);
          if (!values["dry-run"]) {
            out(`Wrote ${report.written.tables} tables, ${report.written.entities} entities, ${report.written.relations} relations and ${report.written.metrics} metrics to ${dir}, all as drafts.`);
            out("Review them, set status: published on what you vouch for, and run `openmeaning check` in CI.");
          }
        }
        // Every table the model was asked about failed: the run did not do its job, whatever else it found.
        return report.tables.failed.length > 0 && report.tables.drafted.length === 0 ? 1 : 0;
      } finally {
        await db.close();
      }
    }

    case "release": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { version: { type: "string" }, out: { type: "string" }, "include-drafts": { type: "boolean" } },
      });
      if (values.version === undefined) throw new UsageError("say which version this release is: --version <n> (1, 2, …)");
      const version = int(values.version, 1);
      if (version < 1) throw new UsageError("--version starts at 1");
      const dir = positionals[0] ?? "ontology";
      const { ontology } = await loadOntology(dir);
      const problems = validateOntology(ontology).filter((i) => i.level === "error");
      if (problems.length) {
        printIssues(problems);
        err(`Not compiled: ${problems.length} errors. Run openmeaning validate ${dir}.`);
        return 1;
      }
      if (ontology.objects.length === 0 && ontology.documents.length === 0) throw new UsageError(`${dir} has no objects/ or documents/ to compile`);
      const { release, issues } = await compileRelease(ontology, { version, compiler: `@open-meaning/cli ${VERSION}`, includeDrafts: !!values["include-drafts"] });
      if (!release) {
        printIssues(issues);
        return 1;
      }
      const body = JSON.stringify(release, null, 2) + "\n";
      if (values.out) await fs.writeFile(values.out, body, "utf8");
      else process.stdout.write(body);
      err(`${values.out ? `Wrote ${values.out}: ` : ""}${release.namespace} version ${release.version}, ${release.objects.length} objects${release.documents ? ` (${release.documents.length} document types)` : ""}, ${release.links.length} links, ${release.hash}${values["include-drafts"] ? " (drafts included: not for production)" : ""}.`);
      return 0;
    }

    case "export": {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { format: { type: "string" }, out: { type: "string" }, lang: { type: "string" } } });
      const { ontology } = await loadOntology(positionals[0] ?? "ontology");
      const format = values.format ?? "json";
      let body: string;
      if (format === "json") body = JSON.stringify(ontology, null, 2) + "\n";
      else if (format === "ossie") body = toYaml(toOssie(ontology, values.lang ? { lang: values.lang } : {}));
      else throw new UsageError(`unknown format "${format}": use json or ossie`);
      if (values.out) {
        await fs.writeFile(values.out, body, "utf8");
        err(`Wrote ${values.out}.`);
      } else process.stdout.write(body);
      return 0;
    }

    case "import": {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { format: { type: "string" }, dialect: { type: "string" } } });
      const file = positionals[0];
      if (!file) throw new UsageError("say which file to import");
      const format = values.format ?? (/\.json$/i.test(file) ? "json" : "ossie");
      if (format !== "ossie" && format !== "json") throw new UsageError(`unknown format "${format}": use json (as export writes it) or ossie`);
      const dir = positionals[1] ?? "ontology";
      const body = await fs.readFile(file, "utf8");
      let r: { ontology: OntologyT; warnings: string[]; exact: boolean };
      if (format === "json") {
        const parsed = Ontology.safeParse(JSON.parse(body));
        if (!parsed.success) throw new UsageError(`${file} is not a openmeaning/1 document: ${parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
        r = { ontology: parsed.data, warnings: [], exact: true };
      } else r = fromOssie(parseYaml(body, { maxAliasCount: 100 }), values.dialect ? { dialect: values.dialect as DialectT } : {});
      for (const w of r.warnings) err(`! ${w}`);
      const o = r.ontology;
      const { tables: _t, entities: _e, relations: _r, metrics: _m, objects: _o, documents: _d, ...manifest } = o;
      await writeManifest(dir, manifest);
      let n = 0;
      for (const t of o.tables) if ((await writeTable(dir, t)) === "written") n++;
      for (const e of o.entities) if ((await writeEntity(dir, e)) === "written") n++;
      for (const m of o.metrics) if ((await writeMetric(dir, m)) === "written") n++;
      for (const ob of o.objects) if ((await writeObject(dir, ob)) === "written") n++;
      for (const d of o.documents) if ((await writeDocument(dir, d)) === "written") n++;
      n += await appendRelations(dir, o.relations);
      out(`${r.exact ? "Restored" : "Imported"} ${n} objects into ${dir}${r.exact ? "" : " as drafts"}; files that already existed were left as they are.${r.exact ? "" : " Run `openmeaning check` to see which hold on your data."}`);
      return 0;
    }

    case "mcp": {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { db: { type: "string" }, "include-drafts": { type: "boolean" }, schema: { type: "string" } } });
      const dir = positionals[0] ?? "ontology";
      await loadOntology(dir);
      const target = (values.db as string | undefined) ?? process.env.OPENMEANING_DB;
      const db = target ? await openDb(target, { ...(list(values.schema) ? { schemas: list(values.schema)! } : {}) }) : undefined;
      await serveStdio(buildTools(cachedLoader(dir), { includeDrafts: !!values["include-drafts"], ...(db ? { db } : {}) }), VERSION);
      err(`openmeaning MCP server on stdio, serving ${dir}${db ? ` with ${db.label}` : ""}${values["include-drafts"] ? " (drafts included)" : ""}.`);
      return -1;
    }

    default:
      throw new UsageError(`unknown command "${cmd}"; run openmeaning help`);
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (e) => {
    if (e instanceof OntologyFileError) {
      for (const p of e.problems) err(`✗ ${p.file}: ${p.message}`);
      process.exitCode = 1;
    } else if (e instanceof UsageError || (e as { code?: string })?.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") {
      err(`openmeaning: ${e.message}`);
      process.exitCode = 2;
    } else {
      err(`openmeaning: ${e instanceof Error ? e.message : String(e)}`);
      process.exitCode = 2;
    }
  },
);
