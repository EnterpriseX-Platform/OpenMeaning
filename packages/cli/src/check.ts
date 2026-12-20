/**
 * `openmeaning check`: prove a committed ontology against the database it describes, the way tests prove code.
 *
 * Every table and listed column must exist; every entity key must be unique and never null; every relation must still
 * join (95% of values found, one side unique); every metric must return one row with a number. A failure on a
 * published object is an error (exit 1); on a draft it is a warning unless --strict. Deprecated objects are skipped.
 */
import {
  judgeKey,
  judgeMetricRows,
  judgeRelation,
  keyCheckSql,
  metricRunSql,
  relationCheckSql,
  relationId,
  validateOntology,
  type Issue,
  type OntologyT,
  type StatusT,
} from "@open-meaning/core";
import type { Db } from "./db/index.js";
import { setEvidence, setRelationEvidence, type Located } from "./files.js";

export type CheckResult = {
  issues: Issue[];
  passed: Array<{ path: string; detail: string }>;
  counts: { errors: number; warnings: number; passed: number };
};

export async function checkOntology(
  db: Db,
  o: OntologyT,
  opts: { strict?: boolean; updateEvidence?: boolean; dir?: string; located?: Located; now?: () => string } = {},
): Promise<CheckResult> {
  const now = opts.now ?? (() => new Date().toISOString());
  const issues: Issue[] = validateOntology(o);
  const passed: CheckResult["passed"] = [];
  const fail = (status: StatusT, code: string, path: string, message: string) =>
    issues.push({ level: status === "published" || opts.strict ? "error" : "warning", code, path, message });

  const catalog = await db.introspect();
  const actual = new Map(catalog.map((t) => [t.name.toLowerCase(), t]));
  const missingTables = new Set<string>();

  for (const t of o.tables) {
    if (t.status === "deprecated") continue;
    const path = `tables/${t.name}`;
    const real = actual.get(t.name.toLowerCase());
    if (!real) {
      missingTables.add(t.name.toLowerCase());
      fail(t.status, "missing_table", path, "the table is not in the database");
      continue;
    }
    const realCols = new Set(real.columns.map((c) => c.name.toLowerCase()));
    const gone = t.columns.filter((c) => !realCols.has(c.name.toLowerCase())).map((c) => c.name);
    if (gone.length) fail(t.status, "missing_column", path, `columns not in the database: ${gone.join(", ")}`);
    const listed = new Set(t.columns.map((c) => c.name.toLowerCase()));
    const undescribed = real.columns.filter((c) => !listed.has(c.name.toLowerCase())).map((c) => c.name);
    if (undescribed.length && t.columns.length) issues.push({ level: "warning", code: "new_column", path, message: `columns the ontology does not describe yet: ${undescribed.join(", ")}` });
    if (!gone.length) passed.push({ path, detail: `${real.columns.length} columns` });
  }
  const reachable = (table: string) => actual.has(table.toLowerCase()) && !missingTables.has(table.toLowerCase());

  const keyCache = new Map<string, boolean>();
  for (const e of o.entities) {
    if (e.status === "deprecated" || !reachable(e.table)) continue;
    const path = `entities/${e.id}`;
    try {
      const r = judgeKey((await db.query(keyCheckSql(e.table, e.key, db.dialect)))[0] ?? { row_count: 0, distinct_count: 0, null_count: 0 }, now());
      keyCache.set(`${e.table.toLowerCase()}|${e.key.join(",").toLowerCase()}`, r.ok);
      if (!r.ok) fail(e.status, "key_not_unique", path, `key ${e.key.join(", ")}: ${r.reason}`);
      else passed.push({ path, detail: `key ${e.key.join(", ")} unique over ${r.evidence.rows} rows` });
      if (opts.updateEvidence && opts.located?.entities.get(e.id)) await setEvidence(opts.located.entities.get(e.id)!, r.evidence);
    } catch (err) {
      fail(e.status, "check_failed", path, (err instanceof Error ? err.message : String(err)).slice(0, 300));
    }
  }

  const relEvidence = new Map<string, Record<string, unknown>>();
  for (const r of o.relations) {
    if (r.status === "deprecated" || !reachable(r.from.table) || !reachable(r.to.table)) continue;
    const id = relationId(r);
    const path = `relations/${id}`;
    try {
      const k = `${r.to.table.toLowerCase()}|${r.to.columns.join(",").toLowerCase()}`;
      let toUnique = keyCache.get(k);
      if (toUnique === undefined) {
        toUnique = judgeKey((await db.query(keyCheckSql(r.to.table, r.to.columns, db.dialect)))[0] ?? { row_count: 0, distinct_count: 0, null_count: 0 }, now()).ok;
        keyCache.set(k, toUnique);
      }
      const j = judgeRelation(((await db.query(relationCheckSql(r, db.dialect)))[0] ?? {}), { toUnique, sampled: true, checkedAt: now() });
      if (!j.ok) fail(r.status, "join_broken", path, j.reason ?? "the join does not hold");
      else {
        if (j.cardinality !== r.cardinality) issues.push({ level: "warning", code: "cardinality_changed", path, message: `the data now says ${j.cardinality}, the file says ${r.cardinality}` });
        passed.push({ path, detail: `${Math.round(j.evidence.matchRate * 1000) / 10}% of ${j.evidence.rowsChecked} values match` });
      }
      relEvidence.set(id, j.evidence);
    } catch (err) {
      fail(r.status, "check_failed", path, (err instanceof Error ? err.message : String(err)).slice(0, 300));
    }
  }
  if (opts.updateEvidence && opts.dir) await setRelationEvidence(opts.dir, relEvidence);

  for (const m of o.metrics) {
    if (m.status === "deprecated") continue;
    const path = `metrics/${m.id}`;
    if (issues.some((i) => i.path === path && i.code === "unsafe_sql")) continue;
    try {
      const j = judgeMetricRows(await db.query(metricRunSql(m.sql)), m.unit);
      if (!j.ok) fail(m.status, j.notFraction ? "percent_not_fraction" : "metric_no_value", path, j.reason ?? "no usable value");
      else {
        passed.push({ path, detail: `value ${j.value}` });
        if (m.evidence && m.evidence.value !== null && j.value !== null && m.evidence.value !== 0) {
          const change = (j.value - m.evidence.value) / Math.abs(m.evidence.value);
          if (Math.abs(change) > 0.5) issues.push({ level: "warning", code: "value_moved", path, message: `value moved ${Math.round(change * 100)}% since ${m.evidence.checkedAt} (${m.evidence.value} → ${j.value})` });
        }
      }
      if (opts.updateEvidence && j.ok && opts.located?.metrics.get(m.id)) await setEvidence(opts.located.metrics.get(m.id)!, { checkedAt: now(), value: j.value });
    } catch (err) {
      fail(m.status, "metric_failed", path, (err instanceof Error ? err.message : String(err)).slice(0, 300));
    }
  }

  const errors = issues.filter((i) => i.level === "error").length;
  return { issues, passed, counts: { errors, warnings: issues.length - errors, passed: passed.length } };
}
