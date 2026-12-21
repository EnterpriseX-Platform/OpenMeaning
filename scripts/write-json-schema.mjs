// Writes the JSON Schemas of openmeaning/1 from the zod schemas in packages/core (the one source of the format).
// One schema per kind of file, so an editor can check each file as it is typed:
//   # yaml-language-server: $schema=https://raw.githubusercontent.com/EnterpriseX-Platform/OpenMeaning/main/spec/schema/table.json
//
//   node scripts/write-json-schema.mjs           write spec/schema/*.json
//   node scripts/write-json-schema.mjs --check   fail if they are not what the code says (CI)
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { DocumentType, Entity, Manifest, Metric, ObjectType, Ontology, Relation, Release, RELEASE_SPEC, SPEC_VERSION, Table } from "../packages/core/dist/index.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "spec", "schema");
const BASE = "https://raw.githubusercontent.com/EnterpriseX-Platform/OpenMeaning/main/spec/schema/";

const kinds = {
  manifest: [Manifest, "openmeaning.yaml: the ontology's name, languages and SQL dialect"],
  table: [Table, "tables/<table>.yaml: what a table and each of its columns mean"],
  entity: [Entity, "entities/<id>.yaml: a business object, the table that holds it and its key"],
  metric: [Metric, "metrics/<id>.yaml: a governed figure and the read-only SQL that computes it"],
  object: [ObjectType, "objects/<id>.yaml: an object type read from a named source, with its key, properties, links and actions"],
  document: [DocumentType, "documents/<id>.yaml: a document type, the metadata known about it and what may be extracted from it"],
  relations: [z.object({ relations: z.array(Relation).default([]) }).strict(), "relations.yaml: how tables join"],
  ontology: [Ontology, "The whole ontology in one document, as `openmeaning export --format json` writes it"],
  release: [Release, "The release `openmeaning release` compiles: what a runtime such as PureMeaning loads", RELEASE_SPEC, "output"],
};

const check = process.argv.includes("--check");
const stale = [];
mkdirSync(outDir, { recursive: true });
for (const [name, [schema, description, spec = SPEC_VERSION, io = "input"]] of Object.entries(kinds)) {
  const json = {
    $id: `${BASE}${name}.json`,
    title: spec === SPEC_VERSION ? `${spec} ${name}` : spec,
    description,
    ...z.toJSONSchema(schema, { io, target: "draft-2020-12" }),
  };
  const body = JSON.stringify(json, null, 2) + "\n";
  const file = path.join(outDir, `${name}.json`);
  if (check) {
    if (!existsSync(file) || readFileSync(file, "utf8").replace(/\r\n/g, "\n") !== body) stale.push(path.relative(root, file));
  } else writeFileSync(file, body);
}
if (stale.length) {
  console.error(`Out of date: ${stale.join(", ")}. Run npm run schema and commit the result.`);
  process.exit(1);
}
console.log(check ? "JSON Schemas are current." : `Wrote ${Object.keys(kinds).length} JSON Schemas to spec/schema.`);
