/**
 * The release: one namespace compiled into one immutable JSON document, `openmeaning-release/0`.
 *
 * A runtime (PureMeaning) loads a release instead of the YAML folder. Everything it needs is resolved and written out
 * in full: text as language maps, every link in each direction it can be followed, a name index in every language,
 * and a content hash that is the release's identity. Field names are snake_case, as runtimes read them.
 *
 * The hash is SHA-256 over canonical JSON: the release without `hash`, keys sorted by their UTF-8 bytes, no
 * whitespace. The same folder and version always give the same hash, so uploading it twice changes nothing.
 */
import { z } from "zod";
import { DOCUMENT_ID, Lang, type DocumentTypeT, type ObjectLinkT, type ObjectTypeT, type OntologyT, type TextT } from "./schema.js";
import { aliasesIn, textMap } from "./text.js";
import { propertyKind, type Issue } from "./validate.js";

export const RELEASE_SPEC = "openmeaning-release/0" as const;

const RText = z.record(Lang, z.string().min(1).max(4000)).meta({ id: "ReleaseText", description: "Text as a map of language tag to text" });
const RAliases = z.record(Lang, z.array(z.string().min(1).max(200))).meta({ id: "ReleaseAliases" });
const ReleaseId = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
const ColumnRef = z.string().min(1).max(200);

export const ReleaseSource = z
  .object({ kind: z.enum(["database", "documents"]), dialect: z.string().optional(), connection: z.string().min(1).max(128) })
  .strict();

export const ReleaseProperty = z
  .object({
    column: ColumnRef.optional(),
    money: z.object({ amount: ColumnRef, currency: ColumnRef.optional(), currency_code: z.string().regex(/^[A-Z]{3}$/).optional() }).strict().optional(),
    fact: z.literal(true).optional(),
    type: z.enum(["text", "integer", "number", "boolean", "date", "datetime", "unknown"]).optional(),
    label: RText.optional(),
    aliases: RAliases.optional(),
    values: z.array(z.string()).optional(),
    sensitivity: z.enum(["public", "internal", "confidential", "restricted"]),
    authority: z.enum(["source", "ontology"]),
  })
  .strict();

export const ReleaseAction = z
  .object({ id: ReleaseId, label: RText.optional(), executor: z.string().min(1).max(128), approval: z.enum(["required", "none"]) })
  .strict();

export const ReleaseObject = z
  .object({
    id: ReleaseId,
    label: RText,
    description: RText.optional(),
    aliases: RAliases.optional(),
    storage: z.enum(["virtual", "cached", "replicated", "native"]),
    source: ReleaseId,
    /** The table in the source, as the source names it. */
    entity: z.string().min(1).max(200),
    key: z.array(ReleaseId).min(1),
    properties: z.record(ReleaseId, ReleaseProperty),
    freshness_seconds: z.number().int().positive().optional(),
    actions: z.array(ReleaseAction),
  })
  .strict();

/** One direction of a link. A link with an inverse appears twice, each naming the other as `inverse`. */
export const ReleaseLink = z
  .object({
    /** `<from object>.<link>`: unique in the release. */
    id: z.string().regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/),
    from: ReleaseId,
    to: ReleaseId,
    label: RText.optional(),
    aliases: RAliases.optional(),
    cardinality: z.enum(["many_to_one", "one_to_one", "one_to_many", "many_to_many"]),
    /** Properties on each side whose values are equal. */
    match: z.object({ from: ReleaseId, to: ReleaseId }).strict().optional(),
    /** A link table in the source: `from` holds this side's key, `to` the other side's. */
    via: z.object({ entity: z.string().min(1).max(200), from: ColumnRef, to: ColumnRef }).strict().optional(),
    via_facts: z.literal(true).optional(),
    inverse: z.string().optional(),
  })
  .strict();

/**
 * What a document type adds to its object: which documents are of the type, and what may be extracted from them.
 * The document type itself is also in `objects`, over its documents source, so it is listed and linked like any object.
 */
export const ReleaseDocument = z
  .object({
    /** The id of the object this document type compiles to. */
    id: ReleaseId,
    /** Only documents whose metadata field has this value are of this type. */
    match: z.object({ field: z.string().min(1).max(128), equals: z.string().min(1).max(200) }).strict().optional(),
    extract: z.array(
      z
        .object({
          /** `<object>.<property>` or `<object>.<link>`. */
          target: z.string().regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/),
          kind: z.enum(["property", "link"]),
          /** The property's type; absent for a link. */
          type: z.enum(["text", "integer", "number", "boolean", "date", "datetime", "unknown"]).optional(),
          range: z.tuple([z.number(), z.number()]).optional(),
          hint: RText.optional(),
        })
        .strict(),
    ),
  })
  .strict();

export const NameTarget = z.object({ kind: z.enum(["object", "property", "link"]), id: z.string() }).strict();

export const Release = z
  .object({
    spec: z.literal(RELEASE_SPEC),
    /** The manifest's name. */
    namespace: z.string().min(1).max(120),
    version: z.number().int().positive(),
    /** `sha256:<hex>` of the canonical JSON without this field. */
    hash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    /** What compiled it: `@open-meaning/cli 0.2.0`. */
    compiler: z.string().min(1).max(120),
    languages: z.array(Lang).min(1),
    sources: z.record(ReleaseId, ReleaseSource),
    objects: z.array(ReleaseObject),
    links: z.array(ReleaseLink),
    /** Document types, when the namespace has any. */
    documents: z.array(ReleaseDocument).optional(),
    /**
     * Every id, label and alias, per language, normalized (Unicode NFC, lower case, single spaces), to what it names.
     * Ids are under the first language. A name can mean more than one thing ("status" of several objects).
     */
    names: z.record(Lang, z.record(z.string(), z.array(NameTarget))),
  })
  .strict();

export type ReleaseT = z.infer<typeof Release>;
export type ReleaseObjectT = z.infer<typeof ReleaseObject>;
export type ReleaseLinkT = z.infer<typeof ReleaseLink>;
export type ReleaseDocumentT = z.infer<typeof ReleaseDocument>;
export type UnhashedRelease = Omit<ReleaseT, "hash">;

/** The form a name is indexed and looked up in. */
export function normalizeName(s: string): string {
  return s.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
}

const enc = new TextEncoder();
function byUtf8(a: string, b: string): number {
  const x = enc.encode(a);
  const y = enc.encode(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return x.length - y.length;
}

/** JSON with keys sorted by their UTF-8 bytes and no whitespace; undefined values are left out. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") {
    if (typeof v === "number" && !Number.isFinite(v)) throw new Error("canonical JSON has no NaN or Infinity");
    return JSON.stringify(v);
  }
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? "null" : canonicalJson(x))).join(",")}]`;
  const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined);
  entries.sort(([a], [b]) => byUtf8(a, b));
  return `{${entries.map(([k, x]) => `${JSON.stringify(k)}:${canonicalJson(x)}`).join(",")}}`;
}

/** `sha256:<hex>` of a release's canonical JSON, without its `hash`. Uses Web Crypto (Node 20+, browsers). */
export async function releaseHash(r: UnhashedRelease | ReleaseT): Promise<string> {
  const { hash: _h, ...rest } = r as ReleaseT;
  const digest = await globalThis.crypto.subtle.digest("SHA-256", enc.encode(canonicalJson(rest)));
  return "sha256:" + [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type CompileOptions = {
  version: number;
  /** Written into the release, e.g. `@open-meaning/cli 0.2.0`. */
  compiler: string;
  /** Compile drafts too (a preview); a release for production holds published objects only. */
  includeDrafts?: boolean;
};

/**
 * Compile the object types of a validated ontology. Run `validateOntology` first and stop on its errors; this adds
 * the problems only a release has (a published object linking to one left out). Returns no release when there are errors.
 */
export async function compileRelease(o: OntologyT, opts: CompileOptions): Promise<{ release?: ReleaseT; issues: Issue[] }> {
  const issues: Issue[] = [];
  const langs = o.languages;
  const keep = (ob: ObjectTypeT) => ob.status === "published" || (opts.includeDrafts === true && ob.status === "draft");
  const kept = o.objects.filter(keep).sort((a, b) => byUtf8(a.id, b.id));
  const keepDoc = (d: DocumentTypeT) => d.status === "published" || (opts.includeDrafts === true && d.status === "draft");
  const keptDocs = o.documents.filter(keepDoc).sort((a, b) => byUtf8(a.id, b.id));
  const keptIds = new Set([...kept.map((x) => x.id), ...keptDocs.map((x) => x.id)]);
  const tableName = (name: string) => o.tables.find((t) => t.name.toLowerCase() === name.toLowerCase())?.name ?? name;

  const text = (t: TextT | undefined) => (t === undefined ? undefined : textMap(t, langs));
  const aliases = (a: ObjectTypeT["aliases"]) => {
    if (a === undefined) return undefined;
    const out: Record<string, string[]> = {};
    for (const l of langs) {
      const list = aliasesIn(a, l, langs);
      if (list.length) out[l] = list;
    }
    return Object.keys(out).length ? out : undefined;
  };

  const objects = kept.map((ob) => ({
    id: ob.id,
    label: textMap(ob.label, langs),
    description: text(ob.description),
    aliases: aliases(ob.aliases),
    storage: ob.storage,
    source: ob.source,
    entity: tableName(ob.table),
    key: ob.key,
    properties: Object.fromEntries(
      Object.entries(ob.properties)
        .sort(([a], [b]) => byUtf8(a, b))
        .map(([name, p]) => {
          const kind = propertyKind(p);
          return [
            name,
            {
              column: kind === "column" ? p.column : undefined,
              money: kind === "money" ? { amount: p.money!.amount, currency: p.money!.currency, currency_code: p.money!.currencyCode } : undefined,
              fact: kind === "fact" ? (true as const) : undefined,
              type: p.type,
              label: text(p.label),
              aliases: aliases(p.aliases),
              values: p.values,
              sensitivity: p.sensitivity,
              authority: p.authority,
            },
          ];
        }),
    ),
    freshness_seconds: ob.freshnessSeconds,
    actions: ob.actions.map((a) => ({ id: a.id, label: text(a.label), executor: a.executor, approval: a.approval })),
  }));
  // A document type is an object over its documents source: its id and metadata are its properties.
  for (const d of keptDocs) {
    const meta = Object.entries(d.metadata).map(([name, m]) => [
      name,
      { column: m.field, type: m.type, label: text(m.label), aliases: aliases(m.aliases), sensitivity: m.sensitivity, authority: "source" as const },
    ]);
    objects.push({
      id: d.id,
      label: textMap(d.label, langs),
      description: text(d.description),
      aliases: aliases(d.aliases),
      storage: "virtual",
      source: d.source,
      entity: "documents",
      key: [DOCUMENT_ID],
      properties: Object.fromEntries(
        [[DOCUMENT_ID, { column: "id", type: "text" as const, sensitivity: "internal" as const, authority: "source" as const }], ...meta].sort(([a], [b]) =>
          byUtf8(a as string, b as string),
        ),
      ),
      freshness_seconds: undefined,
      actions: [],
    } as (typeof objects)[number]);
  }
  objects.sort((a, b) => byUtf8(a.id, b.id));
  const objectById = new Map(o.objects.map((x) => [x.id, x]));
  const documents: ReleaseDocumentT[] = keptDocs.map((d) => ({
    id: d.id,
    match: d.match,
    extract: d.extract.map((x) => {
      const [obId, name] = x.target.split(".") as [string, string];
      const p = objectById.get(obId)?.properties[name];
      if (!keptIds.has(obId)) {
        issues.push({ level: "error", code: "extract_left_out", path: `documents/${d.id}/extract/${x.target}`, message: `extracts into "${obId}", which is not published, so it is not in the release` });
      }
      return { target: x.target, kind: p ? ("property" as const) : ("link" as const), type: p?.type, range: x.range, hint: text(x.hint) };
    }),
  }));

  const flip = { many_to_one: "one_to_many", one_to_many: "many_to_one", one_to_one: "one_to_one", many_to_many: "many_to_many" } as const;
  const links: ReleaseLinkT[] = [];
  for (const ob of kept) {
    for (const l of ob.links as ObjectLinkT[]) {
      if (!keptIds.has(l.to)) {
        issues.push({ level: "error", code: "link_left_out", path: `objects/${ob.id}/links/${l.id}`, message: `links to "${l.to}", which is not published, so it is not in the release` });
        continue;
      }
      const id = `${ob.id}.${l.id}`;
      const back = l.inverse ? `${l.to}.${l.inverse.id}` : undefined;
      links.push({
        id,
        from: ob.id,
        to: l.to,
        label: text(l.label),
        aliases: aliases(l.aliases),
        cardinality: l.cardinality,
        match: l.match,
        via: l.via ? { entity: tableName(l.via.table), from: l.via.from, to: l.via.to } : undefined,
        via_facts: l.viaFacts,
        inverse: back,
      });
      if (l.inverse && back) {
        links.push({
          id: back,
          from: l.to,
          to: ob.id,
          label: text(l.inverse.label),
          aliases: aliases(l.inverse.aliases),
          cardinality: flip[l.cardinality],
          match: l.match ? { from: l.match.to, to: l.match.from } : undefined,
          via: l.via ? { entity: tableName(l.via.table), from: l.via.to, to: l.via.from } : undefined,
          via_facts: l.viaFacts,
          inverse: id,
        });
      }
    }
  }
  links.sort((a, b) => byUtf8(a.id, b.id));

  // The name index: ids under the first language, labels and aliases under their own.
  const names: Record<string, Record<string, Array<{ kind: "object" | "property" | "link"; id: string }>>> = {};
  const add = (lang: string, name: string, kind: "object" | "property" | "link", id: string) => {
    const n = normalizeName(name);
    if (!n) return;
    const forLang = (names[lang] ??= {});
    const list = (forLang[n] ??= []);
    if (!list.some((x) => x.kind === kind && x.id === id)) list.push({ kind, id });
  };
  const addText = (t: Record<string, string> | undefined, kind: "object" | "property" | "link", id: string) => {
    for (const [l, s] of Object.entries(t ?? {})) add(l, s, kind, id);
  };
  const addAliases = (a: Record<string, string[]> | undefined, kind: "object" | "property" | "link", id: string) => {
    for (const [l, list] of Object.entries(a ?? {})) for (const s of list) add(l, s, kind, id);
  };
  const first = langs[0]!;
  for (const ob of objects) {
    add(first, ob.id, "object", ob.id);
    addText(ob.label, "object", ob.id);
    addAliases(ob.aliases, "object", ob.id);
    for (const [name, p] of Object.entries(ob.properties)) {
      const pid = `${ob.id}.${name}`;
      add(first, name, "property", pid);
      addText(p.label, "property", pid);
      addAliases(p.aliases, "property", pid);
    }
  }
  for (const l of links) {
    add(first, l.id.split(".")[1]!, "link", l.id);
    addText(l.label, "link", l.id);
    addAliases(l.aliases, "link", l.id);
  }
  const sortedNames = Object.fromEntries(
    Object.entries(names)
      .sort(([a], [b]) => byUtf8(a, b))
      .map(([l, m]) => [
        l,
        Object.fromEntries(
          Object.entries(m)
            .sort(([a], [b]) => byUtf8(a, b))
            .map(([n, list]) => [n, list.sort((a, b) => byUtf8(a.kind + a.id, b.kind + b.id))]),
        ),
      ]),
  );

  const usedSources = new Set(objects.map((x) => x.source));
  const sources = Object.fromEntries(
    Object.entries(o.sources ?? {})
      .filter(([name]) => usedSources.has(name))
      .sort(([a], [b]) => byUtf8(a, b))
      .map(([name, s]) => [name, { kind: s.kind, dialect: s.dialect, connection: s.connection }]),
  );

  if (issues.some((i) => i.level === "error")) return { issues };
  const unhashed: UnhashedRelease = {
    spec: RELEASE_SPEC,
    namespace: o.name,
    version: opts.version,
    compiler: opts.compiler,
    languages: [...langs],
    sources,
    objects,
    links,
    documents: documents.length ? documents : undefined,
    names: sortedNames,
  };
  // Drop undefined so the document and its hash agree on what is in it.
  const clean = JSON.parse(JSON.stringify(unhashed)) as UnhashedRelease;
  const release = Release.parse({ ...clean, hash: await releaseHash(clean) });
  return { release, issues };
}

/** Check a release a runtime is about to load: the schema, and that its hash is the hash of its content. */
export async function verifyRelease(input: unknown): Promise<{ release?: ReleaseT; problems: string[] }> {
  const r = Release.safeParse(input);
  if (!r.success) return { problems: r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`) };
  const want = await releaseHash(r.data);
  return want === r.data.hash ? { release: r.data, problems: [] } : { problems: [`hash is ${r.data.hash} but the content hashes to ${want}`] };
}
