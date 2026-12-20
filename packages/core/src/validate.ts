/**
 * Checks an ontology needs no database for: every reference points at something that exists, every metric query is
 * read-only, published objects stand on published ones, and published text is in every declared language.
 * The database checks (does the join hold, does the key hold, does the metric return one number) are `check`'s job.
 */
import { readOnlySqlProblem, tablesNamedIn } from "./sqlGuard.js";
import { textLanguages } from "./text.js";
import { fanoutProblems } from "./fanout.js";
import { relationId, type OntologyT, type StatusT, type TableT, type TextT } from "./schema.js";

export type Issue = { level: "error" | "warning"; code: string; path: string; message: string };

export function validateOntology(o: OntologyT): Issue[] {
  const issues: Issue[] = [];
  const err = (code: string, path: string, message: string) => issues.push({ level: "error", code, path, message });
  const warn = (code: string, path: string, message: string) => issues.push({ level: "warning", code, path, message });
  const langs = o.languages;

  const tables = new Map<string, TableT>();
  for (const t of o.tables) {
    const k = t.name.toLowerCase();
    if (tables.has(k)) err("duplicate_table", `tables/${t.name}`, `table "${t.name}" is described twice`);
    tables.set(k, t);
    const seen = new Set<string>();
    for (const c of t.columns) {
      const ck = c.name.toLowerCase();
      if (seen.has(ck)) err("duplicate_column", `tables/${t.name}`, `column "${c.name}" is listed twice`);
      seen.add(ck);
      if (c.format === "percent" && c.unit && !/%|percent|ratio|fraction/i.test(c.unit)) {
        warn("percent_unit", `tables/${t.name}`, `column "${c.name}" is a percent but its unit says "${c.unit}"`);
      }
    }
  }
  const table = (name: string) => tables.get(name.toLowerCase());
  const hasColumn = (t: TableT, col: string) => t.columns.length === 0 || t.columns.some((c) => c.name.toLowerCase() === col.toLowerCase());
  const standsOn = (path: string, status: StatusT, t: TableT | undefined) => {
    if (status === "published" && t && t.status !== "published") {
      warn("published_on_unpublished", path, `published, but its table "${t.name}" is ${t.status}`);
    }
  };

  const entityIds = new Set<string>();
  for (const e of o.entities) {
    const path = `entities/${e.id}`;
    if (entityIds.has(e.id)) err("duplicate_entity", path, `entity "${e.id}" is defined twice`);
    entityIds.add(e.id);
    const t = table(e.table);
    if (!t) {
      err("unknown_table", path, `table "${e.table}" is not described in tables/`);
      continue;
    }
    for (const k of e.key) if (!hasColumn(t, k)) err("unknown_column", path, `key column "${k}" is not a column of "${t.name}"`);
    if (e.labelColumn && !hasColumn(t, e.labelColumn)) err("unknown_column", path, `label column "${e.labelColumn}" is not a column of "${t.name}"`);
    standsOn(path, e.status, t);
  }

  const relIds = new Set<string>();
  for (const r of o.relations) {
    const id = relationId(r);
    const path = `relations/${id}`;
    if (relIds.has(id)) err("duplicate_relation", path, "this relation is listed twice");
    relIds.add(id);
    if (r.from.columns.length !== r.to.columns.length) err("column_count", path, "from and to name a different number of columns");
    for (const end of [r.from, r.to]) {
      const t = table(end.table);
      if (!t) {
        err("unknown_table", path, `table "${end.table}" is not described in tables/`);
        continue;
      }
      for (const c of end.columns) if (!hasColumn(t, c)) err("unknown_column", path, `"${c}" is not a column of "${t.name}"`);
      standsOn(path, r.status, t);
    }
  }

  const metricIds = new Set<string>();
  for (const m of o.metrics) {
    const path = `metrics/${m.id}`;
    if (metricIds.has(m.id)) err("duplicate_metric", path, `metric "${m.id}" is defined twice`);
    metricIds.add(m.id);
    const problem = readOnlySqlProblem(m.sql);
    if (problem) err("unsafe_sql", path, problem);
    const named = tablesNamedIn(m.sql);
    for (const name of m.tables) {
      const t = table(name);
      if (!t) err("unknown_table", path, `table "${name}" is not described in tables/`);
      else standsOn(path, m.status, t);
      const leaf = (name.split(".").pop() ?? name).toLowerCase();
      if (!problem && !named.some((n) => n === name.toLowerCase() || n.split(".").pop() === leaf)) {
        warn("table_not_in_sql", path, `lists "${name}" but its query does not read it`);
      }
    }
    if (!problem) for (const f of fanoutProblems(m.sql, o)) warn("join_fanout", path, f);
    if (m.unit === "percent" && m.target !== undefined && Math.abs(m.target) > 1) {
      warn("percent_target", path, `a percent target is a fraction (0.95 for 95%); this one is ${m.target}`);
    }
    if (m.unit === "currency" && !m.currency) warn("no_currency", path, "a currency metric should say which currency (currency: THB)");
    if (m.status === "published" && !m.definition) warn("no_definition", path, "a published metric should say what it is (definition)");
  }

  // Published text in every declared language; text only in declared languages.
  const textChecks: Array<[string, StatusT, Array<TextT | undefined>]> = [
    ...o.tables.map((t): [string, StatusT, Array<TextT | undefined>] => [`tables/${t.name}`, t.status, [t.description, ...t.columns.map((c) => c.meaning)]]),
    ...o.entities.map((e): [string, StatusT, Array<TextT | undefined>] => [`entities/${e.id}`, e.status, [e.label, e.description]]),
    ...o.metrics.map((m): [string, StatusT, Array<TextT | undefined>] => [`metrics/${m.id}`, m.status, [m.label, m.definition, m.scope]]),
  ];
  for (const [path, status, texts] of textChecks) {
    const missing = new Set<string>();
    const undeclared = new Set<string>();
    for (const t of texts) {
      if (t === undefined) continue;
      const have = textLanguages(t, langs);
      for (const l of langs) if (!have.includes(l)) missing.add(l);
      for (const l of have) if (!langs.includes(l)) undeclared.add(l);
    }
    if (status === "published" && missing.size) warn("missing_language", path, `some text is not given in ${[...missing].join(", ")}`);
    if (undeclared.size) warn("undeclared_language", path, `text in ${[...undeclared].join(", ")}, which openmeaning.yaml does not list`);
  }

  // Family members should have the same columns.
  const families = new Map<string, TableT[]>();
  for (const t of o.tables) if (t.family) families.set(t.family.id, [...(families.get(t.family.id) ?? []), t]);
  for (const [id, members] of families) {
    const shapes = new Set(members.map((t) => t.columns.map((c) => c.name.toLowerCase()).sort().join(",")));
    if (shapes.size > 1) warn("family_shape", `families/${id}`, `tables of family "${id}" do not have the same columns`);
  }

  return issues.sort((a, b) => (a.level === b.level ? a.path.localeCompare(b.path) : a.level === "error" ? -1 : 1));
}
