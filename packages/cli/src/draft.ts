/**
 * `openmeaning draft`: propose an ontology for a database, and keep only what the data supports.
 *
 *   1. Read the catalog and profile each table (counts, ranges, the codes of low-cardinality columns).
 *   2. A model describes each table: what it is, what each column means, what its codes stand for, and the business
 *      object one row is. Code keeps a code's label only if that code occurs, a column only if it exists, an entity
 *      only if its key is unique and never null on the data.
 *   3. Join candidates come from declared foreign keys, column names and the model. Each is run: kept only when at
 *      least 95% of values are found on the other side and one side is unique.
 *   4. A model proposes governed metrics. Each must pass the read-only guard and return one row with a number.
 *   5. Tables of the same shape that differ by period (`x`, `x_fy2568`) are marked as one family, by rule.
 *
 * Everything is written as a draft (status: draft, source: suggested) and nothing a person wrote is overwritten.
 */
import { z } from "zod";
import {
  Id,
  findFamilies,
  judgeKey,
  judgeMetricRows,
  judgeRelation,
  keyCheckSql,
  metricRunSql,
  readOnlySqlProblem,
  fanoutProblems,
  relationCheckSql,
  relationId,
  textIn,
  type ColumnT,
  type DialectT,
  type EntityT,
  type MetricT,
  type OntologyT,
  type RelationT,
  type TableT,
  type TextT,
} from "@open-meaning/core";
import type { Db, TableInfo } from "./db/index.js";
import type { Generate } from "./model.js";
import { profileTable, type TableProfile } from "./profile.js";
import { appendRelations, writeEntity, writeMetric, writeTable } from "./files.js";

export type DraftOptions = {
  dir: string;
  languages: string[];
  tables?: string[];
  exclude?: string[];
  maxTables: number;
  samples: number;
  maxMetrics: number;
  concurrency: number;
  dryRun: boolean;
  now?: () => string;
  log?: (line: string) => void;
};

export type Dropped = { item: string; reason: string };
export type DraftReport = {
  tables: { drafted: string[]; skippedExisting: string[]; failed: Dropped[] };
  entities: { kept: string[]; dropped: Dropped[] };
  relations: { kept: string[]; dropped: Dropped[] };
  metrics: { kept: Array<{ id: string; value: number | null }>; dropped: Dropped[] };
  families: Array<{ id: string; members: string[] }>;
  written: { tables: number; entities: number; relations: number; metrics: number };
};

// ---- What the model is asked for --------------------------------------------------------------------------------

const LangText = z.record(z.string(), z.string());
const TableAnswer = z.object({
  description: LangText,
  grain: LangText.optional(),
  columns: z.array(
    z.object({
      name: z.string(),
      meaning: LangText,
      unit: z.string().nullable().optional(),
      format: z.enum(["number", "currency", "percent"]).nullable().optional(),
      time: z.boolean().nullable().optional(),
      values: z.array(z.object({ code: z.string(), label: LangText })).nullable().optional(),
    }),
  ),
  entity: z
    .object({
      id: z.string(),
      label: LangText,
      description: LangText.nullable().optional(),
      aliases: z.record(z.string(), z.array(z.string())).nullable().optional(),
      key: z.array(z.string()).min(1),
      labelColumn: z.string().nullable().optional(),
    })
    .nullable(),
});

const RelationsAnswer = z.object({
  relations: z.array(
    z.object({ fromTable: z.string(), fromColumns: z.array(z.string()).min(1), toTable: z.string(), toColumns: z.array(z.string()).min(1), label: LangText.nullable().optional() }),
  ),
});

const MetricsAnswer = z.object({
  metrics: z.array(
    z.object({
      id: z.string(),
      label: LangText,
      definition: LangText,
      scope: LangText.nullable().optional(),
      aliases: z.record(z.string(), z.array(z.string())).nullable().optional(),
      unit: z.enum(["currency", "percent", "count", "days", "number"]),
      currency: z.string().nullable().optional(),
      sql: z.string(),
      tables: z.array(z.string()).min(1),
      direction: z.enum(["higher", "lower"]).nullable().optional(),
    }),
  ),
});

const TABLE_SYSTEM = `You document a database table for a semantic layer that people and AI agents read before they query it.
Say what the table is and what each listed column means, in every requested language, plainly and briefly: a description is one sentence, a column meaning is one sentence a business reader understands.
- Describe only the listed columns, using their exact names.
- For a column whose most common values are listed and look like codes, give the meaning of each listed code. Never invent a code.
- Give a unit (THB, baht, items, km, days) only when the name or values make it clear. Use format "percent" only for a column whose values are fractions between 0 and 1, "currency" for money.
- Set time true for a column holding a date or a period (year, month, fiscal year).
- grain says what one row is ("one budget request in one fiscal year").
- If one row is one business object (an agency, an order, a budget request), give it as entity: a snake_case id, a label, other names people use, the key column(s) that identify one row, and the column a person recognises it by. Otherwise entity is null.`;

const RELATIONS_SYSTEM = `You find how the tables of a database join. Propose a join where a column (or columns) of one table holds the key of another table: the join a database designer intended.
- Use exact table and column names from the list. Prefer joins that end at a table's key.
- Give a short label of how the join reads ("submitted by", "belongs to") in every requested language.
- Every proposal is checked against the data afterwards, so do not propose a join only because two columns share a type or a name like "id".`;

const metricsSystem = (dialect: DialectT, max: number) => `You define governed metrics for a database: the figures someone responsible for this data would track and ask about.
Each metric is one read-only SQL query in the ${dialect} dialect that returns exactly one row with one numeric column named value.
- Use only the tables and columns listed, with their exact names.
- A percent is a fraction: 0.744 means 74.4%.
- A rate over many rows is a ratio of sums (SUM(a) / SUM(b)), never an average of per-row rates. Guard divisions with NULLIF(x, 0).
- When tables form a family of periods, read the current one and say the period in scope.
- Filter coded columns by their listed codes, exactly as written.
- No LIMIT, no ORDER BY, no parameters, no comments.
- id is snake_case. definition says what is counted, over what, in one sentence. scope says the period, class or status covered. aliases are other names people use. Give currency (ISO 4217) for money, and direction when higher or lower is clearly better.
- Do not repeat a metric listed as already defined.
Propose at most ${max} metrics, the most useful first.`;

// ---- Helpers ----------------------------------------------------------------------------------------------------

async function mapPool<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
}

/** Keep the requested languages; a text with none of them is dropped. */
function pickText(t: Record<string, string> | null | undefined, langs: string[]): TextT | undefined {
  if (!t) return undefined;
  const out: Record<string, string> = {};
  for (const l of langs) {
    const v = t[l]?.trim();
    if (v) out[l] = v.slice(0, 4000);
  }
  return Object.keys(out).length ? out : undefined;
}

function pickAliases(a: Record<string, string[]> | null | undefined, langs: string[]): Record<string, string[]> | undefined {
  if (!a) return undefined;
  const out: Record<string, string[]> = {};
  for (const l of langs) {
    const v = [...new Set((a[l] ?? []).map((s) => s.trim()).filter((s) => s && s.length <= 200))].slice(0, 20);
    if (v.length) out[l] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

const toId = (s: string) => s.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^[^a-z]+/, "").replace(/_+$/, "").slice(0, 64);
const leaf = (name: string) => (name.split(".").pop() ?? name).toLowerCase();
const singular = (s: string) => (s.endsWith("ies") ? s.slice(0, -3) + "y" : s.endsWith("ses") ? s.slice(0, -2) : s.endsWith("s") ? s.slice(0, -1) : s);
const globRe = (g: string) => new RegExp("^" + g.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$", "i");

function first(t: TextT | undefined, langs: string[]): string | undefined {
  return textIn(t, langs[0] ?? "en", langs);
}

// ---- The engine -------------------------------------------------------------------------------------------------

export async function draftOntology(db: Db, generate: Generate, existing: OntologyT, opts: DraftOptions): Promise<DraftReport> {
  const now = opts.now ?? (() => new Date().toISOString());
  const log = opts.log ?? (() => undefined);
  const langs = opts.languages;
  const report: DraftReport = {
    tables: { drafted: [], skippedExisting: [], failed: [] },
    entities: { kept: [], dropped: [] },
    relations: { kept: [], dropped: [] },
    metrics: { kept: [], dropped: [] },
    families: [],
    written: { tables: 0, entities: 0, relations: 0, metrics: 0 },
  };

  // 1. Catalog and selection.
  const catalog = await db.introspect();
  const byName = new Map(catalog.map((t) => [t.name.toLowerCase(), t]));
  const include = opts.tables?.length ? opts.tables.map(globRe) : null;
  const exclude = (opts.exclude ?? []).map(globRe);
  let selected = catalog.filter((t) => (!include || include.some((r) => r.test(t.name))) && !exclude.some((r) => r.test(t.name)));
  if (selected.length > opts.maxTables) {
    log(`${selected.length} tables match; drafting the first ${opts.maxTables} (raise --max-tables or narrow --tables).`);
    selected = selected.slice(0, opts.maxTables);
  }
  const described = new Map(existing.tables.map((t) => [t.name.toLowerCase(), t]));
  const toDraft = selected.filter((t) => {
    if (described.has(t.name.toLowerCase())) {
      report.tables.skippedExisting.push(t.name);
      return false;
    }
    return true;
  });

  // 2. Families, by rule, over every selected table.
  const familyOf = new Map<string, { id: string; period: string }>();
  for (const f of findFamilies(selected.map((t) => ({ name: t.name, columns: t.columns })))) {
    report.families.push({ id: f.id, members: f.members.map((m) => `${m.table} (${m.period})`) });
    for (const m of f.members) familyOf.set(m.table.toLowerCase(), { id: f.id, period: m.period });
  }

  // 3. Describe each table.
  log(`Profiling and describing ${toDraft.length} table(s)…`);
  const keyCache = new Map<string, boolean>();
  const keyHolds = async (table: string, cols: string[]): Promise<{ ok: boolean; reason?: string; evidence: EntityT["evidence"] }> => {
    const r = judgeKey((await db.query(keyCheckSql(table, cols, db.dialect)))[0] ?? { row_count: 0, distinct_count: 0, null_count: 0 }, now());
    keyCache.set(`${table.toLowerCase()}|${cols.join(",").toLowerCase()}`, r.ok);
    return r;
  };
  const newTables: TableT[] = [];
  const newEntities: EntityT[] = [];
  const takenEntityIds = new Set(existing.entities.map((e) => e.id));

  await mapPool(toDraft, opts.concurrency, async (info) => {
    const profile = await profileTable(db, info, { samples: opts.samples, maxColumns: 120 });
    if (profile.error) {
      report.tables.failed.push({ item: info.name, reason: `could not profile: ${profile.error}` });
      return;
    }
    let answer: z.infer<typeof TableAnswer>;
    try {
      answer = await generate({ name: "table_description", schema: TableAnswer, system: TABLE_SYSTEM, prompt: tablePrompt(profile, langs, familyOf.get(info.name.toLowerCase())) });
    } catch (e) {
      report.tables.failed.push({ item: info.name, reason: e instanceof Error ? e.message : String(e) });
      return;
    }
    newTables.push(buildTable(info, profile, answer, langs, familyOf.get(info.name.toLowerCase())));
    report.tables.drafted.push(info.name);
    const ent = answer.entity;
    if (!ent) return;
    const id = toId(ent.id);
    const colName = (c: string) => info.columns.find((x) => x.name.toLowerCase() === c.toLowerCase())?.name;
    const key = ent.key.map(colName);
    if (!Id.safeParse(id).success) return void report.entities.dropped.push({ item: ent.id, reason: "not a usable id" });
    if (takenEntityIds.has(id)) return void report.entities.dropped.push({ item: id, reason: "an entity with this id already exists" });
    if (key.some((k) => !k)) return void report.entities.dropped.push({ item: id, reason: `key ${ent.key.join(", ")} is not a column of ${info.name}` });
    const check = await keyHolds(info.name, key as string[]).catch((e) => ({ ok: false, reason: String(e instanceof Error ? e.message : e), evidence: undefined }));
    if (!check.ok) return void report.entities.dropped.push({ item: id, reason: `key ${key.join(", ")}: ${check.reason}` });
    takenEntityIds.add(id);
    const label = pickText(ent.label, langs);
    if (!label) return void report.entities.dropped.push({ item: id, reason: "no label in the requested languages" });
    const labelColumn = ent.labelColumn ? colName(ent.labelColumn) : undefined;
    newEntities.push({
      id,
      label,
      ...(pickText(ent.description, langs) ? { description: pickText(ent.description, langs)! } : {}),
      ...(pickAliases(ent.aliases, langs) ? { aliases: pickAliases(ent.aliases, langs)! } : {}),
      table: info.name,
      key: key as string[],
      ...(labelColumn ? { labelColumn } : {}),
      ...(check.evidence ? { evidence: check.evidence } : {}),
      status: "draft",
      source: "suggested",
      version: 1,
    });
    report.entities.kept.push(id);
  });

  // 4. Joins: declared keys, names, and the model's proposals, each run on the data.
  const allTables = [...existing.tables, ...newTables];
  const keysOf = new Map<string, string[][]>();
  const addKey = (t: string, k: string[]) => keysOf.set(t.toLowerCase(), [...(keysOf.get(t.toLowerCase()) ?? []), k]);
  for (const t of selected) if (t.primaryKey.length) addKey(t.name, t.primaryKey);
  for (const e of [...existing.entities, ...newEntities]) addKey(e.table, e.key);

  type Candidate = { from: { table: string; columns: string[] }; to: { table: string; columns: string[] }; label?: TextT; origin: string };
  const candidates: Candidate[] = [];
  for (const t of selected) for (const fk of t.foreignKeys) candidates.push({ from: { table: t.name, columns: fk.columns }, to: { table: fk.refTable, columns: fk.refColumns }, origin: "declared" });
  for (const target of selected) {
    for (const key of keysOf.get(target.name.toLowerCase()) ?? []) {
      if (key.length !== 1) continue;
      const k = key[0]!.toLowerCase();
      const s = singular(leaf(target.name));
      const names = new Set([k, `${s}_${k}`, `${s}_id`, `${s}_code`]);
      for (const src of selected) {
        if (src === target) continue;
        for (const c of src.columns) if (names.has(c.name.toLowerCase())) candidates.push({ from: { table: src.name, columns: [c.name] }, to: { table: target.name, columns: [key[0]!] }, origin: "name" });
      }
    }
  }
  if (selected.length > 1) {
    try {
      const answer = await generate({ name: "relations", schema: RelationsAnswer, system: RELATIONS_SYSTEM, prompt: relationsPrompt(selected, keysOf, allTables, langs) });
      for (const r of answer.relations.slice(0, 60)) {
        const label = pickText(r.label, langs);
        candidates.push({ from: { table: r.fromTable, columns: r.fromColumns }, to: { table: r.toTable, columns: r.toColumns }, ...(label ? { label } : {}), origin: "model" });
      }
    } catch (e) {
      log(`The model could not propose joins (${e instanceof Error ? e.message : e}); checking declared and name-based ones only.`);
    }
  }

  const existingRelIds = new Set(existing.relations.map((r) => relationId(r)));
  const kept = new Map<string, RelationT>();
  const resolve = (end: { table: string; columns: string[] }) => {
    const t = byName.get(end.table.toLowerCase());
    if (!t) return null;
    const cols = end.columns.map((c) => t.columns.find((x) => x.name.toLowerCase() === c.toLowerCase())?.name);
    return cols.every(Boolean) ? { table: t.name, columns: cols as string[] } : null;
  };
  const isUnique = async (end: { table: string; columns: string[] }) => {
    const cacheKey = `${end.table.toLowerCase()}|${end.columns.join(",").toLowerCase()}`;
    if (keyCache.has(cacheKey)) return keyCache.get(cacheKey)!;
    return (await keyHolds(end.table, end.columns)).ok;
  };
  const probe = async (from: { table: string; columns: string[] }, to: { table: string; columns: string[] }) => {
    const counts = (await db.query(relationCheckSql({ from, to }, db.dialect)))[0] ?? {};
    return judgeRelation(counts, { toUnique: await isUnique(to), sampled: true, checkedAt: now() });
  };
  const seenCandidates = new Set<string>();
  for (const c of candidates.slice(0, 120)) {
    const from = resolve(c.from);
    const to = resolve(c.to);
    const name = `${c.from.table}(${c.from.columns.join(",")})->${c.to.table}(${c.to.columns.join(",")})`;
    if (!from || !to) {
      report.relations.dropped.push({ item: name, reason: "names a table or column that does not exist" });
      continue;
    }
    if (from.columns.length !== to.columns.length) {
      report.relations.dropped.push({ item: name, reason: "the two sides name a different number of columns" });
      continue;
    }
    const id = relationId({ from, to });
    const reverse = relationId({ from: to, to: from });
    if (seenCandidates.has(id) || seenCandidates.has(reverse)) continue;
    seenCandidates.add(id);
    if (existingRelIds.has(id) || existingRelIds.has(reverse)) continue;
    try {
      let j = await probe(from, to);
      let rel = { from, to };
      if (j.ok && j.cardinality === "one_to_many") {
        const flipped = await probe(to, from);
        if (flipped.ok && flipped.cardinality === "many_to_one") {
          j = flipped;
          rel = { from: to, to: from };
        }
      }
      if (!j.ok) {
        report.relations.dropped.push({ item: id, reason: `${j.reason} (${c.origin})` });
        continue;
      }
      const finalId = relationId(rel);
      kept.set(finalId, { from: rel.from, to: rel.to, cardinality: j.cardinality!, ...(c.label ? { label: c.label } : {}), evidence: j.evidence, status: "draft", source: "suggested" });
    } catch (e) {
      report.relations.dropped.push({ item: id, reason: `the check failed: ${e instanceof Error ? e.message : e}` });
    }
  }
  const newRelations = [...kept.values()];
  report.relations.kept = newRelations.map((r) => relationId(r));

  // 5. Metrics.
  const newMetrics: MetricT[] = [];
  if (opts.maxMetrics > 0 && allTables.length) {
    const taken = new Set(existing.metrics.map((m) => m.id));
    let proposals: z.infer<typeof MetricsAnswer>["metrics"] = [];
    try {
      proposals = (
        await generate({
          name: "metrics",
          schema: MetricsAnswer,
          system: metricsSystem(db.dialect, opts.maxMetrics),
          prompt: metricsPrompt(allTables, [...existing.entities, ...newEntities], [...existing.relations, ...newRelations], existing.metrics, langs),
        })
      ).metrics.slice(0, opts.maxMetrics);
    } catch (e) {
      log(`The model could not propose metrics: ${e instanceof Error ? e.message : e}`);
    }
    for (const p of proposals) {
      const id = toId(p.id);
      const drop = (reason: string) => report.metrics.dropped.push({ item: id || p.id, reason });
      if (!Id.safeParse(id).success) {
        drop("not a usable id");
        continue;
      }
      if (taken.has(id)) {
        drop("a metric with this id already exists");
        continue;
      }
      const unsafe = readOnlySqlProblem(p.sql);
      if (unsafe) {
        drop(unsafe);
        continue;
      }
      // A query that runs and returns one number can still count rows twice: refuse join fan-out by rule.
      const fanout = fanoutProblems(p.sql, { tables: allTables, relations: [...existing.relations, ...newRelations] });
      if (fanout.length) {
        drop(fanout[0]!);
        continue;
      }
      const tables = p.tables.map((t) => byName.get(t.toLowerCase())?.name).filter((t): t is string => !!t);
      if (!tables.length) {
        drop(`reads no table that exists (${p.tables.join(", ")})`);
        continue;
      }
      const label = pickText(p.label, langs);
      if (!label) {
        drop("no label in the requested languages");
        continue;
      }
      let rows: Array<Record<string, unknown>>;
      try {
        rows = await db.query(metricRunSql(p.sql));
      } catch (e) {
        drop(`the query failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`);
        continue;
      }
      const j = judgeMetricRows(rows, p.unit);
      if (!j.ok) {
        drop(j.reason ?? "no usable value");
        continue;
      }
      taken.add(id);
      const currency = p.unit === "currency" && p.currency && /^[A-Z]{3}$/.test(p.currency.toUpperCase()) ? p.currency.toUpperCase() : undefined;
      newMetrics.push({
        id,
        label,
        definition: pickText(p.definition, langs),
        ...(pickAliases(p.aliases, langs) ? { aliases: pickAliases(p.aliases, langs)! } : {}),
        unit: p.unit,
        ...(currency ? { currency } : {}),
        sql: p.sql.trim().replace(/;+\s*$/, ""),
        tables,
        ...(pickText(p.scope, langs) ? { scope: pickText(p.scope, langs)! } : {}),
        ...(p.direction ? { direction: p.direction } : {}),
        evidence: { checkedAt: now(), value: j.value },
        status: "draft",
        source: "suggested",
        version: 1,
      });
      report.metrics.kept.push({ id, value: j.value });
    }
  }

  // 6. Write.
  if (!opts.dryRun) {
    for (const t of newTables) if ((await writeTable(opts.dir, t)) === "written") report.written.tables++;
    for (const e of newEntities) if ((await writeEntity(opts.dir, e)) === "written") report.written.entities++;
    report.written.relations = await appendRelations(opts.dir, newRelations);
    for (const m of newMetrics) if ((await writeMetric(opts.dir, m)) === "written") report.written.metrics++;
  }
  return report;
}

function buildTable(info: TableInfo, profile: TableProfile, a: z.infer<typeof TableAnswer>, langs: string[], family?: { id: string; period: string }): TableT {
  const answered = new Map(a.columns.map((c) => [c.name.toLowerCase(), c]));
  const columns: ColumnT[] = info.columns.map((col) => {
    const ans = answered.get(col.name.toLowerCase());
    const prof = profile.columns.find((p) => p.name === col.name);
    const codes = new Set((prof?.top ?? []).map((t) => t.value));
    const values: Record<string, TextT> = {};
    for (const v of ans?.values ?? []) {
      const label = pickText(v.label, langs);
      // A code's label is kept only when the code occurs in the data.
      if (label && codes.has(v.code)) values[v.code] = label;
    }
    // A percent is a fraction: a column whose values run past 1.5 is not one.
    const maxVal = prof?.max !== undefined ? Number(prof.max) : NaN;
    const format = ans?.format === "percent" && Number.isFinite(maxVal) && maxVal > 1.5 ? undefined : ans?.format ?? undefined;
    return {
      name: col.name,
      type: col.type,
      ...(pickText(ans?.meaning, langs) ? { meaning: pickText(ans?.meaning, langs)! } : {}),
      ...(ans?.unit ? { unit: ans.unit.slice(0, 40) } : {}),
      ...(format ? { format } : {}),
      ...(Object.keys(values).length ? { values } : {}),
      ...(ans?.time || col.type === "date" || col.type === "datetime" ? { time: true } : {}),
      ...(prof?.sensitive ? { sensitivity: "pii" as const } : {}),
    };
  });
  return {
    name: info.name,
    ...(pickText(a.description, langs) ? { description: pickText(a.description, langs)! } : {}),
    ...(pickText(a.grain, langs) ? { grain: pickText(a.grain, langs)! } : {}),
    ...(family ? { family } : {}),
    columns,
    status: "draft",
    source: "suggested",
  };
}

function tablePrompt(p: TableProfile, langs: string[], family?: { id: string; period: string }): string {
  return JSON.stringify(
    {
      languages: langs,
      table: p.name,
      kind: p.kind,
      rows: p.rows,
      ...(p.primaryKey.length ? { primaryKey: p.primaryKey } : {}),
      ...(family ? { family: `${family.id}, period ${family.period}` } : {}),
      columns: p.columns.map((c) => ({
        name: c.name,
        type: c.type,
        filled: p.rows ? `${Math.round((c.nonNull / p.rows) * 100)}%` : "0%",
        distinct: c.distinct,
        ...(c.min !== undefined ? { min: c.min, max: c.max } : {}),
        ...(c.top ? { mostCommon: c.top.map((t) => t.value) } : {}),
        ...(c.sensitive ? { note: "personal or secret data; values not shown" } : {}),
      })),
    },
    null,
    1,
  );
}

function relationsPrompt(tables: TableInfo[], keys: Map<string, string[][]>, described: TableT[], langs: string[]): string {
  const desc = new Map(described.map((t) => [t.name.toLowerCase(), t]));
  return JSON.stringify(
    {
      languages: langs,
      tables: tables.map((t) => ({
        name: t.name,
        ...(first(desc.get(t.name.toLowerCase())?.description, langs) ? { about: first(desc.get(t.name.toLowerCase())?.description, langs) } : {}),
        keys: keys.get(t.name.toLowerCase()) ?? [],
        columns: t.columns.map((c) => `${c.name} ${c.type}`),
      })),
    },
    null,
    1,
  );
}

function metricsPrompt(tables: TableT[], entities: EntityT[], relations: RelationT[], existing: MetricT[], langs: string[]): string {
  return JSON.stringify(
    {
      languages: langs,
      tables: tables.map((t) => ({
        name: t.name,
        about: first(t.description, langs),
        ...(first(t.grain, langs) ? { oneRow: first(t.grain, langs) } : {}),
        ...(t.family ? { family: `${t.family.id}, period ${t.family.period}` } : {}),
        columns: t.columns.map((c) => ({
          name: c.name,
          type: c.type,
          ...(first(c.meaning, langs) ? { meaning: first(c.meaning, langs) } : {}),
          ...(c.unit ? { unit: c.unit } : {}),
          ...(c.format ? { format: c.format } : {}),
          ...(c.values ? { codes: Object.fromEntries(Object.entries(c.values).map(([k, v]) => [k, first(v, langs)])) } : {}),
        })),
      })),
      entities: entities.map((e) => ({ id: e.id, label: first(e.label, langs), table: e.table, key: e.key })),
      joins: relations.map((r) => `${r.from.table}(${r.from.columns.join(",")}) -> ${r.to.table}(${r.to.columns.join(",")})`),
      alreadyDefined: existing.map((m) => ({ id: m.id, label: first(m.label, langs) })),
    },
    null,
    1,
  );
}

/**
 * A stand-in for a model, for `draft --offline`: nothing leaves the machine and no key is needed. It describes
 * nothing; it proposes each table with a primary key as an entity, and leaves joins to the declared foreign keys and
 * column names. Every proposal still goes through the same checks on the data, so what comes out is a structural
 * skeleton a person fills in with meanings, units, codes and metrics.
 */
export function offlineModel(languages: string[]): Generate {
  const lang = languages[0] ?? "en";
  const humanize = (s: string) => s.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  return (async (req: { name: string; prompt: string }) => {
    if (req.name === "table_description") {
      const p = JSON.parse(req.prompt) as { table: string; primaryKey?: string[] };
      const id = toId(singular(leaf(p.table)));
      return {
        description: {},
        columns: [],
        entity: p.primaryKey?.length && id ? { id, label: { [lang]: humanize(id) }, key: p.primaryKey } : null,
      };
    }
    if (req.name === "relations") return { relations: [] };
    if (req.name === "metrics") return { metrics: [] };
    throw new Error(`no offline answer for ${req.name}`);
  }) as Generate;
}
