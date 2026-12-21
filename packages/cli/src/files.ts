/**
 * The ontology on disk: one YAML file per object, so a pull request shows exactly what changed.
 *
 *   openmeaning.yaml      the manifest: spec, name, languages, dialect
 *   tables/<table>.yaml     a table and its columns
 *   entities/<id>.yaml      a business object
 *   metrics/<id>.yaml       a governed figure
 *   relations.yaml          every relation, under `relations:`
 *   objects/<id>.yaml       an object type: a business object read from a named source
 *   documents/<id>.yaml     a document type: documents in a documents source, and what may be extracted
 *
 * Tools add files; they never overwrite one a person may have edited. Evidence updates go through the YAML
 * document API so comments and key order survive.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { parseDocument, stringify } from "yaml";
import { z } from "zod";
import {
  DocumentType,
  Entity,
  Manifest,
  Metric,
  ObjectType,
  Ontology,
  Relation,
  SPEC_VERSION,
  Table,
  relationId,
  type DocumentTypeT,
  type EntityT,
  type ManifestT,
  type MetricT,
  type ObjectTypeT,
  type OntologyT,
  type RelationT,
  type TableT,
} from "@open-meaning/core";

export const MANIFEST_FILE = "openmeaning.yaml";
export const RELATIONS_FILE = "relations.yaml";

export type Where = { file: string };
export type Located = {
  tables: Map<string, string>;
  entities: Map<string, string>;
  metrics: Map<string, string>;
  objects: Map<string, string>;
  documents: Map<string, string>;
};

export class OntologyFileError extends Error {
  constructor(public readonly problems: Array<{ file: string; message: string }>) {
    super(problems.map((p) => `${p.file}: ${p.message}`).join("\n"));
    this.name = "OntologyFileError";
  }
}

const exists = async (p: string) => fs.access(p).then(() => true, () => false);

async function yamlFiles(dir: string): Promise<string[]> {
  if (!(await exists(dir))) return [];
  return (await fs.readdir(dir)).filter((f) => /\.ya?ml$/i.test(f)).sort().map((f) => path.join(dir, f));
}

function zodMessage(e: z.ZodError): string {
  return e.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
}

/** Read an ontology folder. Throws OntologyFileError naming every file with a problem. */
export async function loadOntology(dir: string): Promise<{ ontology: OntologyT; located: Located }> {
  const problems: Array<{ file: string; message: string }> = [];
  const read = async <T>(file: string, schema: z.ZodType<T>): Promise<T | undefined> => {
    try {
      const doc = parseDocument(await fs.readFile(file, "utf8"), { prettyErrors: true });
      if (doc.errors.length) {
        problems.push({ file, message: doc.errors.map((e) => e.message).join("; ") });
        return undefined;
      }
      const r = schema.safeParse(doc.toJS());
      if (!r.success) {
        problems.push({ file, message: zodMessage(r.error) });
        return undefined;
      }
      return r.data;
    } catch (e) {
      problems.push({ file, message: e instanceof Error ? e.message : String(e) });
      return undefined;
    }
  };

  const manifestPath = path.join(dir, MANIFEST_FILE);
  if (!(await exists(manifestPath))) throw new OntologyFileError([{ file: manifestPath, message: `not found; run \`openmeaning init ${dir}\`` }]);
  const manifest = await read(manifestPath, Manifest);
  const located: Located = { tables: new Map(), entities: new Map(), metrics: new Map(), objects: new Map(), documents: new Map() };
  const tables: TableT[] = [];
  for (const f of await yamlFiles(path.join(dir, "tables"))) {
    const t = await read(f, Table);
    if (t) {
      tables.push(t);
      located.tables.set(t.name.toLowerCase(), f);
    }
  }
  const entities: EntityT[] = [];
  for (const f of await yamlFiles(path.join(dir, "entities"))) {
    const e = await read(f, Entity);
    if (e) {
      entities.push(e);
      located.entities.set(e.id, f);
    }
  }
  const metrics: MetricT[] = [];
  for (const f of await yamlFiles(path.join(dir, "metrics"))) {
    const m = await read(f, Metric);
    if (m) {
      metrics.push(m);
      located.metrics.set(m.id, f);
    }
  }
  const objects: ObjectTypeT[] = [];
  for (const f of await yamlFiles(path.join(dir, "objects"))) {
    const ob = await read(f, ObjectType);
    if (ob) {
      objects.push(ob);
      located.objects.set(ob.id, f);
    }
  }
  const documents: DocumentTypeT[] = [];
  for (const f of await yamlFiles(path.join(dir, "documents"))) {
    const d = await read(f, DocumentType);
    if (d) {
      documents.push(d);
      located.documents.set(d.id, f);
    }
  }
  const relFile = path.join(dir, RELATIONS_FILE);
  const relations = (await exists(relFile)) ? (await read(relFile, z.object({ relations: z.array(Relation).default([]) }).strict()))?.relations ?? [] : [];

  if (problems.length || !manifest) throw new OntologyFileError(problems);
  const ontology = Ontology.parse({ ...manifest, tables, entities, relations, metrics, objects, documents });
  return { ontology, located };
}

/** A file name for a table: its name with anything a file system dislikes replaced. */
export function tableFileName(name: string): string {
  return name.replace(/[^\p{L}\p{M}\p{N}_.-]+/gu, "_") + ".yaml";
}

/** Drop undefined values (and empty objects/arrays a tool left) so files stay short. */
function compact<T>(v: T): T {
  if (Array.isArray(v)) return v.map(compact) as T;
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (x === undefined) continue;
      const c = compact(x);
      if (c && typeof c === "object" && !Array.isArray(c) && Object.keys(c).length === 0) continue;
      out[k] = c;
    }
    return out as T;
  }
  return v;
}

export function toYaml(v: unknown): string {
  return stringify(compact(v), { lineWidth: 0, minContentWidth: 0 });
}

async function writeIfAbsent(file: string, body: string): Promise<"written" | "exists"> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  try {
    await fs.writeFile(file, body, { encoding: "utf8", flag: "wx" });
    return "written";
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return "exists";
    throw e;
  }
}

export async function writeManifest(dir: string, m: ManifestT): Promise<"written" | "exists"> {
  return writeIfAbsent(path.join(dir, MANIFEST_FILE), toYaml(Manifest.parse(m)));
}

export async function writeTable(dir: string, t: TableT): Promise<"written" | "exists"> {
  return writeIfAbsent(path.join(dir, "tables", tableFileName(t.name)), toYaml(Table.parse(t)));
}

export async function writeEntity(dir: string, e: EntityT): Promise<"written" | "exists"> {
  return writeIfAbsent(path.join(dir, "entities", `${e.id}.yaml`), toYaml(Entity.parse(e)));
}

export async function writeMetric(dir: string, m: MetricT): Promise<"written" | "exists"> {
  return writeIfAbsent(path.join(dir, "metrics", `${m.id}.yaml`), toYaml(Metric.parse(m)));
}

export async function writeDocument(dir: string, d: DocumentTypeT): Promise<"written" | "exists"> {
  return writeIfAbsent(path.join(dir, "documents", `${d.id}.yaml`), toYaml(DocumentType.parse(d)));
}

export async function writeObject(dir: string, ob: ObjectTypeT): Promise<"written" | "exists"> {
  return writeIfAbsent(path.join(dir, "objects", `${ob.id}.yaml`), toYaml(ObjectType.parse(ob)));
}

/** Add relations to relations.yaml, skipping any already there. Returns how many were added. */
export async function appendRelations(dir: string, rels: RelationT[]): Promise<number> {
  const file = path.join(dir, RELATIONS_FILE);
  const doc = (await exists(file)) ? parseDocument(await fs.readFile(file, "utf8")) : parseDocument("relations: []\n");
  const current = (doc.toJS()?.relations ?? []) as RelationT[];
  const have = new Set(current.map((r) => relationId(Relation.parse(r))));
  let added = 0;
  for (const r of rels) {
    const parsed = Relation.parse(r);
    if (have.has(relationId(parsed))) continue;
    doc.addIn(["relations"], doc.createNode(compact(parsed)));
    have.add(relationId(parsed));
    added++;
  }
  if (added) await fs.writeFile(file, doc.toString({ lineWidth: 0 }), "utf8");
  return added;
}

/** Set `evidence` on one object file (an entity or metric), keeping the rest of the file as it is. */
export async function setEvidence(file: string, evidence: Record<string, unknown>): Promise<void> {
  const doc = parseDocument(await fs.readFile(file, "utf8"));
  doc.set("evidence", doc.createNode(evidence));
  await fs.writeFile(file, doc.toString({ lineWidth: 0 }), "utf8");
}

/** Set `evidence` on the relations in relations.yaml whose ids are in `byId`. */
export async function setRelationEvidence(dir: string, byId: Map<string, Record<string, unknown>>): Promise<void> {
  const file = path.join(dir, RELATIONS_FILE);
  if (!(await exists(file)) || byId.size === 0) return;
  const doc = parseDocument(await fs.readFile(file, "utf8"));
  const list = (doc.toJS()?.relations ?? []) as unknown[];
  list.forEach((r, i) => {
    const ev = byId.get(relationId(Relation.parse(r)));
    if (ev) doc.setIn(["relations", i, "evidence"], doc.createNode(ev));
  });
  await fs.writeFile(file, doc.toString({ lineWidth: 0 }), "utf8");
}

export function newManifest(name: string, languages: string[], dialect: ManifestT["dialect"]): ManifestT {
  return Manifest.parse({ spec: SPEC_VERSION, name, languages, dialect });
}
