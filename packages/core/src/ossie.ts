/**
 * Apache Ossie (incubating, spec 0.3.0.dev0) in and out.
 *
 * Export: tables become datasets, columns fields, entity keys primary keys, relations relationships, metrics metrics.
 * Ossie has no languages, statuses or evidence, so the whole ontology also rides in an `OPENMEANING` non-portable extension,
 * and an OpenMeaning reader gets it back exactly. A metric that is one aggregate over one table (`SELECT SUM(x) AS value FROM t`)
 * becomes a portable dataset metric; any other query travels only as a dialect-specific scalar query.
 *
 * Import: an Ossie document from another tool becomes drafts (source: imported) for a person to review and `check`.
 * Computed fields, query datasets and cross-dataset metrics have no faithful OpenMeaning form yet; they are reported, not guessed.
 * Pure: objects in, objects out. Reading and writing YAML is the caller's.
 */
import { Ontology, SPEC_VERSION, type ColumnTypeT, type DialectT, type OntologyT, type TableT } from "./schema.js";
import { allAliases, textIn } from "./text.js";
import { quoteIdent } from "./probes.js";
import { readOnlySqlProblem, tablesNamedIn } from "./sqlGuard.js";

export const OSSIE_VERSION = "0.3.0.dev0";
export const OSSIE_VENDOR = "OPENMEANING";

type OssieExpression = { sql?: string; nonportable_dialects?: Array<{ dialect: string; expression: string }> };
type OssieAiContext = string | { instructions?: string; synonyms?: string[]; examples?: string[] };
type OssieExtension = { vendor_name: string; data: Record<string, unknown> };
export type OssieField = {
  name: string;
  expression: OssieExpression;
  datatype?: string;
  dimension?: { is_time?: boolean };
  label?: string;
  display_name?: string;
  description?: string;
  ai_context?: OssieAiContext;
};
export type OssieMetric = {
  name: string;
  expression: OssieExpression;
  display_name?: string;
  description?: string;
  datatype?: string;
  ai_context?: OssieAiContext;
};
export type OssieDataset = {
  name: string;
  source: string | { kind: string; identifier: string[] };
  primary_key?: string[];
  unique_keys?: string[][];
  description?: string;
  ai_context?: OssieAiContext;
  fields?: OssieField[];
  metrics?: OssieMetric[];
};
export type OssieRelationship = {
  name: string;
  from: string;
  to: string;
  from_columns: string[];
  to_columns: string[];
  cardinality?: "ManyToOne" | "OneToMany" | "OneToOne";
  ai_context?: OssieAiContext;
};
export type OssieDocument = {
  version: string;
  name: string;
  description?: string;
  ai_context?: OssieAiContext;
  datasets: OssieDataset[];
  relationships?: OssieRelationship[];
  metrics?: OssieMetric[];
  nonportable_extensions?: OssieExtension[];
};

const DATATYPE_OUT: Partial<Record<ColumnTypeT, string>> = {
  text: "String",
  integer: "Integer",
  number: "Decimal",
  boolean: "Boolean",
  date: "Date",
  datetime: "DateTime",
};
const DATATYPE_IN: Record<string, ColumnTypeT> = {
  String: "text",
  Integer: "integer",
  Decimal: "number",
  Float: "number",
  Boolean: "boolean",
  Date: "date",
  DateTime: "datetime",
  DateTimeTz: "datetime",
};
const CARD_OUT = { many_to_one: "ManyToOne", one_to_many: "OneToMany", one_to_one: "OneToOne" } as const;
const CARD_IN = { ManyToOne: "many_to_one", OneToMany: "one_to_many", OneToOne: "one_to_one" } as const;

/** An Ossie name: letters, digits and underscores. */
export function ossieName(s: string): string {
  const n = s.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  return /^[A-Za-z_]/.test(n) ? n : `_${n || "x"}`;
}

const SIMPLE_METRIC = /^\s*select\s+([\s\S]+?)\s+as\s+["`]?value["`]?\s+from\s+((?:"[^"]+"|`[^`]+`|[\w$]+)(?:\.(?:"[^"]+"|`[^`]+`|[\w$]+))*)\s*;?\s*$/i;
const unquote = (s: string) => s.split(".").map((p) => p.replace(/^["`]|["`]$/g, "")).join(".");

/** Ontology → Ossie document. `lang` picks the language for descriptions (default: the first). */
export function toOssie(o: OntologyT, opts: { lang?: string } = {}): OssieDocument {
  const lang = opts.lang ?? o.languages[0] ?? "en";
  const t = (x: Parameters<typeof textIn>[0]) => textIn(x, lang, o.languages);
  const datasetName = new Map(o.tables.map((tb) => [tb.name.toLowerCase(), ossieName(tb.name)]));
  const dsOf = (table: string) => datasetName.get(table.toLowerCase()) ?? ossieName(table);
  const metricsByTable = new Map<string, OssieMetric[]>();
  const modelMetrics: OssieMetric[] = [];

  for (const m of o.metrics) {
    if (m.status === "deprecated") continue;
    const base = {
      name: ossieName(m.id),
      ...(t(m.label) ? { display_name: t(m.label)! } : {}),
      ...(t(m.definition) ? { description: t(m.definition)! } : {}),
      datatype: m.unit === "count" ? "Integer" : "Decimal",
      ...(allAliases(m.aliases).length ? { ai_context: { synonyms: allAliases(m.aliases) } } : {}),
    };
    const simple = m.sql.match(SIMPLE_METRIC);
    const table = simple ? unquote(simple[2]!) : undefined;
    if (simple && table && datasetName.has(table.toLowerCase()) && !/\b(where|group|join|having|union|limit|order)\b/i.test(simple[1]!)) {
      const list = metricsByTable.get(table.toLowerCase()) ?? [];
      list.push({ ...base, expression: { sql: simple[1]!.trim() } });
      metricsByTable.set(table.toLowerCase(), list);
    } else {
      modelMetrics.push({ ...base, expression: { nonportable_dialects: [{ dialect: dialectName(o.dialect), expression: `(${m.sql.trim().replace(/;+\s*$/, "")})` }] } });
    }
  }

  const datasets: OssieDataset[] = o.tables
    .filter((tb) => tb.status !== "deprecated")
    .map((tb) => {
      const entity = o.entities.find((e) => e.table.toLowerCase() === tb.name.toLowerCase() && e.status !== "deprecated");
      const synonyms = entity ? [...new Set([...o.languages.map((l) => textIn(entity.label, l, o.languages)).filter((x): x is string => !!x), ...allAliases(entity.aliases)])] : [];
      const instructions = [t(tb.grain) ? `One row: ${t(tb.grain)}` : "", tb.family ? `Part of family ${tb.family.id} (${tb.family.period}).` : ""].filter(Boolean).join(" ");
      const ds: OssieDataset = {
        name: dsOf(tb.name),
        source: { kind: "table", identifier: tb.name.split(".") },
        ...(entity ? { primary_key: entity.key.map(ossieName) } : {}),
        ...(t(tb.description) ? { description: t(tb.description)! } : {}),
        ...(synonyms.length || instructions ? { ai_context: { ...(instructions ? { instructions } : {}), ...(synonyms.length ? { synonyms } : {}) } } : {}),
        fields: tb.columns.map((c) => {
          const sqlName = /^[A-Za-z_][A-Za-z0-9_]*$/.test(c.name) ? c.name : `"${c.name.replace(/"/g, '""')}"`;
          const field: OssieField = { name: ossieName(c.name), expression: { sql: sqlName } };
          if (c.type in DATATYPE_OUT) field.datatype = DATATYPE_OUT[c.type];
          if (c.time) field.dimension = { is_time: true };
          if (t(c.meaning)) field.description = t(c.meaning)!;
          return field;
        }),
        ...(metricsByTable.get(tb.name.toLowerCase())?.length ? { metrics: metricsByTable.get(tb.name.toLowerCase())! } : {}),
      };
      return ds;
    });

  const relationships: OssieRelationship[] = o.relations
    .filter((r) => r.status !== "deprecated")
    .map((r) => ({
      name: ossieName(`${r.from.table}_${r.from.columns.join("_")}_to_${r.to.table}`),
      from: dsOf(r.from.table),
      to: dsOf(r.to.table),
      from_columns: r.from.columns.map(ossieName),
      to_columns: r.to.columns.map(ossieName),
      cardinality: CARD_OUT[r.cardinality],
      ...(t(r.label) ? { ai_context: t(r.label)! } : {}),
    }));

  return {
    version: OSSIE_VERSION,
    name: ossieName(o.name),
    ...(t(o.description) ? { description: t(o.description)! } : {}),
    datasets,
    ...(relationships.length ? { relationships } : {}),
    ...(modelMetrics.length ? { metrics: modelMetrics } : {}),
    nonportable_extensions: [{ vendor_name: OSSIE_VENDOR, data: { spec: SPEC_VERSION, ontology: o as unknown as Record<string, unknown> } }],
  };
}

function dialectName(d: DialectT): string {
  return ({ postgres: "POSTGRESQL", mysql: "MYSQL", sqlite: "SQLITE", duckdb: "DUCKDB", snowflake: "SNOWFLAKE", bigquery: "BIGQUERY", other: "ANSI_SQL" } as const)[d];
}

export type OssieImport = { ontology: OntologyT; warnings: string[]; exact: boolean };

const BARE = /^\s*["`]?([\p{L}_][\p{L}\p{N}_$ ]*)["`]?\s*$/u;
const snake = (s: string) => {
  const id = s.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^[^a-z]+/, "").replace(/_+$/, "");
  return (id || "item").slice(0, 64);
};
const human = (s: string) => s.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

/** Ossie document → ontology. A document OpenMeaning exported comes back exactly; anything else becomes drafts. */
export function fromOssie(doc: OssieDocument, opts: { name?: string; dialect?: DialectT } = {}): OssieImport {
  const ext = doc.nonportable_extensions?.find((e) => e.vendor_name === OSSIE_VENDOR);
  if (ext && ext.data && (ext.data as { spec?: unknown }).spec === SPEC_VERSION && (ext.data as { ontology?: unknown }).ontology) {
    return { ontology: Ontology.parse((ext.data as { ontology: unknown }).ontology), warnings: [], exact: true };
  }
  const warnings: string[] = [];
  const dialect = opts.dialect ?? "other";
  const tableOf = new Map<string, string>();
  const columnOf = new Map<string, Map<string, string>>();
  const tables: TableT[] = [];
  const entities: OntologyT["entities"] = [];
  const metrics: OntologyT["metrics"] = [];

  for (const ds of doc.datasets ?? []) {
    let table: string | undefined;
    if (typeof ds.source === "string") {
      if (/^[\w$.]+$/.test(ds.source.trim())) table = ds.source.trim();
      else warnings.push(`dataset ${ds.name}: its source is a query, which has no OpenMeaning form yet; skipped`);
    } else if (ds.source?.kind === "table" && Array.isArray(ds.source.identifier) && ds.source.identifier.length) {
      table = ds.source.identifier.join(".");
    } else {
      warnings.push(`dataset ${ds.name}: source kind "${(ds.source as { kind?: string })?.kind}" is not supported; skipped`);
    }
    if (!table) continue;
    tableOf.set(ds.name, table);
    const cols = new Map<string, string>();
    columnOf.set(ds.name, cols);
    const columns: TableT["columns"] = [];
    for (const f of ds.fields ?? []) {
      const m = f.expression?.sql?.match(BARE);
      if (!m) {
        warnings.push(`dataset ${ds.name}, field ${f.name}: a computed field has no OpenMeaning form yet; skipped`);
        continue;
      }
      const col = m[1]!.trim();
      cols.set(f.name, col);
      columns.push({
        name: col,
        type: (f.datatype && DATATYPE_IN[f.datatype]) || "unknown",
        ...(f.description ? { meaning: f.description } : {}),
        ...(f.dimension?.is_time ? { time: true } : {}),
      });
    }
    tables.push({ name: table, ...(ds.description ? { description: ds.description } : {}), columns, status: "draft", source: "imported" });
    const synonyms = typeof ds.ai_context === "object" ? ds.ai_context.synonyms ?? [] : [];
    if (ds.primary_key?.length) {
      entities.push({
        id: snake(ds.name),
        label: human(ds.name),
        ...(ds.description ? { description: ds.description } : {}),
        ...(synonyms.length ? { aliases: synonyms } : {}),
        table,
        key: ds.primary_key.map((k) => cols.get(k) ?? k),
        status: "draft",
        source: "imported",
        version: 1,
      });
    }
    for (const m of ds.metrics ?? []) {
      if (!m.expression?.sql) {
        warnings.push(`metric ${m.name}: only a dialect-specific expression; skipped`);
        continue;
      }
      metrics.push({
        id: snake(m.name),
        label: m.display_name ?? human(m.name),
        ...(m.description ? { definition: m.description } : {}),
        ...(typeof m.ai_context === "object" && m.ai_context.synonyms?.length ? { aliases: m.ai_context.synonyms } : {}),
        unit: m.datatype === "Integer" ? "count" : "number",
        sql: `SELECT ${m.expression.sql} AS value FROM ${quoteIdent(table, dialect === "other" ? "postgres" : dialect)}`,
        tables: [table],
        status: "draft",
        source: "imported",
        version: 1,
      });
    }
  }
  // A model-wide metric comes in only when it carries a whole read-only query for the dialect being imported into
  // (how this library writes one). Anything else would need a SQL generator, which is not what this library is.
  const knownTables = new Map(tables.map((t) => [t.name.toLowerCase(), t.name]));
  for (const m of doc.metrics ?? []) {
    const own = opts.dialect ? m.expression?.nonportable_dialects?.find((d) => d.dialect.toUpperCase() === dialectName(dialect)) : undefined;
    const sql = own?.expression.trim().replace(/^\(([\s\S]*)\)$/, "$1").trim();
    if (!sql || !/^(select|with)\b/i.test(sql) || readOnlySqlProblem(sql)) {
      warnings.push(`metric ${m.name}: a model-wide metric needs a whole read-only query for your dialect (--dialect) to come in; skipped`);
      continue;
    }
    const read = tablesNamedIn(sql).map((t) => knownTables.get(t.toLowerCase())).filter((t): t is string => !!t);
    if (!read.length) {
      warnings.push(`metric ${m.name}: its query reads no dataset of this model; skipped`);
      continue;
    }
    metrics.push({
      id: snake(m.name),
      label: m.display_name ?? human(m.name),
      ...(m.description ? { definition: m.description } : {}),
      ...(typeof m.ai_context === "object" && m.ai_context.synonyms?.length ? { aliases: m.ai_context.synonyms } : {}),
      unit: m.datatype === "Integer" ? "count" : "number",
      sql,
      tables: [...new Set(read)],
      status: "draft",
      source: "imported",
      version: 1,
    });
  }

  const relations: OntologyT["relations"] = [];
  for (const r of doc.relationships ?? []) {
    const ft = tableOf.get(r.from);
    const tt = tableOf.get(r.to);
    if (!ft || !tt) {
      warnings.push(`relationship ${r.name}: a dataset it names was skipped`);
      continue;
    }
    relations.push({
      from: { table: ft, columns: r.from_columns.map((c) => columnOf.get(r.from)?.get(c) ?? c) },
      to: { table: tt, columns: r.to_columns.map((c) => columnOf.get(r.to)?.get(c) ?? c) },
      cardinality: CARD_IN[r.cardinality ?? "ManyToOne"],
      ...(typeof r.ai_context === "string" ? { label: r.ai_context } : {}),
      status: "draft",
      source: "imported",
    });
  }

  const ontology = Ontology.parse({
    spec: SPEC_VERSION,
    name: opts.name ?? doc.name,
    ...(doc.description ? { description: doc.description } : {}),
    languages: ["en"],
    dialect,
    tables,
    entities,
    relations,
    metrics,
  });
  return { ontology, warnings, exact: false };
}
