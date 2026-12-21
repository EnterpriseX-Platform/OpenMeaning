/**
 * Checks an ontology needs no database for: every reference points at something that exists, every metric query is
 * read-only, published objects stand on published ones, and published text is in every declared language.
 * The database checks (does the join hold, does the key hold, does the metric return one number) are `check`'s job.
 */
import { readOnlySqlProblem, tablesNamedIn } from "./sqlGuard.js";
import { textLanguages } from "./text.js";
import { fanoutProblems } from "./fanout.js";
import { DOCUMENT_ID, relationId, type DocumentTypeT, type ObjectPropertyT, type ObjectTypeT, type OntologyT, type StatusT, type TableT, type TextT } from "./schema.js";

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

  validateObjects(o, table, hasColumn, err, warn);

  // Published text in every declared language; text only in declared languages.
  const textChecks: Array<[string, StatusT, Array<TextT | undefined>]> = [
    ...o.tables.map((t): [string, StatusT, Array<TextT | undefined>] => [`tables/${t.name}`, t.status, [t.description, ...t.columns.map((c) => c.meaning)]]),
    ...o.entities.map((e): [string, StatusT, Array<TextT | undefined>] => [`entities/${e.id}`, e.status, [e.label, e.description]]),
    ...o.metrics.map((m): [string, StatusT, Array<TextT | undefined>] => [`metrics/${m.id}`, m.status, [m.label, m.definition, m.scope]]),
    ...o.objects.map((ob): [string, StatusT, Array<TextT | undefined>] => [
      `objects/${ob.id}`,
      ob.status,
      [ob.label, ob.description, ...Object.values(ob.properties).map((p) => p.label), ...ob.links.flatMap((l) => [l.label, l.inverse?.label]), ...ob.actions.map((a) => a.label)],
    ]),
    ...o.documents.map((d): [string, StatusT, Array<TextT | undefined>] => [
      `documents/${d.id}`,
      d.status,
      [d.label, d.description, ...Object.values(d.metadata).map((m) => m.label), ...d.extract.map((x) => x.hint)],
    ]),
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

/** Which of column, money and fact a property uses; anything but exactly one is an error. */
export function propertyKind(p: ObjectPropertyT): "column" | "money" | "fact" | undefined {
  const kinds = [p.column !== undefined && "column", p.money !== undefined && "money", p.fact === true && "fact"].filter(Boolean);
  return kinds.length === 1 ? (kinds[0] as "column" | "money" | "fact") : undefined;
}

type Report = (code: string, path: string, message: string) => void;

function validateObjects(
  o: OntologyT,
  table: (name: string) => TableT | undefined,
  hasColumn: (t: TableT, col: string) => boolean,
  err: Report,
  warn: Report,
): void {
  const sources = o.sources ?? {};
  const objects = new Map<string, ObjectTypeT>();
  for (const ob of o.objects) {
    if (objects.has(ob.id)) err("duplicate_object", `objects/${ob.id}`, `object "${ob.id}" is defined twice`);
    objects.set(ob.id, ob);
  }
  const documents = new Map<string, DocumentTypeT>();
  for (const d of o.documents) {
    const path = `documents/${d.id}`;
    if (documents.has(d.id)) err("duplicate_document", path, `document type "${d.id}" is defined twice`);
    if (objects.has(d.id)) err("duplicate_object", path, `"${d.id}" is both an object type and a document type`);
    documents.set(d.id, d);
  }

  for (const d of o.documents) {
    const path = `documents/${d.id}`;
    const src = sources[d.source];
    if (!src) err("unknown_source", path, `source "${d.source}" is not declared under sources: in openmeaning.yaml`);
    else if (src.kind !== "documents") err("source_kind", path, `source "${d.source}" is a database; a document type reads a documents source`);
    if (d.metadata[DOCUMENT_ID]) err("reserved_property", path, `"${DOCUMENT_ID}" is the document's own id; give this metadata property another name`);
    const seen = new Set<string>();
    for (const x of d.extract) {
      const xp = `${path}/extract/${x.target}`;
      if (seen.has(x.target)) err("duplicate_extract", xp, `"${x.target}" is listed twice`);
      seen.add(x.target);
      const [obId, name] = x.target.split(".") as [string, string];
      const ob = objects.get(obId);
      if (!ob) {
        err("unknown_object", xp, `"${obId}" is not in objects/`);
        continue;
      }
      if (d.status === "published" && ob.status !== "published") warn("published_on_unpublished", xp, `published, but it extracts into "${obId}", which is ${ob.status}`);
      const p = ob.properties[name];
      const l = ob.links.find((y) => y.id === name);
      if (p) {
        if (propertyKind(p) !== "fact") err("extract_kind", xp, `"${x.target}" reads the source; only a fact: true property can be extracted`);
        if (x.range) {
          if (p.type !== "integer" && p.type !== "number") err("extract_range", xp, `a range is for integer or number properties; "${x.target}" is ${p.type ?? "untyped"}`);
          if (x.range[0] > x.range[1]) err("extract_range", xp, `range [${x.range[0]}, ${x.range[1]}] is empty`);
        }
      } else if (l) {
        if (!l.viaFacts) err("extract_kind", xp, `"${x.target}" is a link the data holds; only a viaFacts link can be extracted`);
        if (l.to !== d.id) err("extract_link_target", xp, `"${x.target}" links to "${l.to}", not to this document type "${d.id}"`);
        if (x.range) err("extract_range", xp, "a link has no range");
      } else err("unknown_property", xp, `"${name}" is neither a property nor a link of "${obId}"`);
    }
  }

  for (const ob of o.objects) {
    const path = `objects/${ob.id}`;
    const src = sources[ob.source];
    if (!src) err("unknown_source", path, `source "${ob.source}" is not declared under sources: in openmeaning.yaml`);
    else if (src.kind !== "database") err("source_kind", path, `source "${ob.source}" holds documents; an object type reads a database`);
    const t = table(ob.table);
    if (!t) err("unknown_table", path, `table "${ob.table}" is not described in tables/`);
    else if (ob.status === "published" && t.status !== "published") warn("published_on_unpublished", path, `published, but its table "${t.name}" is ${t.status}`);
    const col = (c: string, what: string) => {
      if (t && !hasColumn(t, c)) err("unknown_column", path, `${what} "${c}" is not a column of "${t.name}"`);
    };

    for (const [name, p] of Object.entries(ob.properties)) {
      const kind = propertyKind(p);
      if (!kind) {
        err("property_kind", path, `property "${name}" needs exactly one of column, money or fact: true`);
        continue;
      }
      if (kind === "column") col(p.column!, `property "${name}" reads`);
      if (kind === "money") {
        col(p.money!.amount, `property "${name}" reads its amount from`);
        if ((p.money!.currency === undefined) === (p.money!.currencyCode === undefined)) {
          err("money_currency", path, `money property "${name}" needs exactly one of currency (a column) or currencyCode (THB)`);
        } else if (p.money!.currency) col(p.money!.currency, `property "${name}" reads its currency from`);
      }
      if (kind === "fact" && !p.type) err("fact_type", path, `fact property "${name}" needs a type`);
    }
    for (const k of ob.key) {
      const p = ob.properties[k];
      if (!p) err("unknown_property", path, `key "${k}" is not one of its properties`);
      else if (propertyKind(p) !== "column") err("key_kind", path, `key "${k}" must read a column`);
    }

    const linkIds = new Set<string>();
    for (const l of ob.links) {
      const lp = `${path}/links/${l.id}`;
      if (linkIds.has(l.id)) err("duplicate_link", lp, `link "${l.id}" is listed twice`);
      linkIds.add(l.id);
      if (ob.properties[l.id]) err("link_name", lp, `"${l.id}" is both a property and a link`);
      const doc = documents.get(l.to);
      if (doc) {
        if (!l.viaFacts || l.match || l.via) err("link_kind", lp, `links to the document type "${doc.id}", so it needs viaFacts: true and nothing else`);
        if (ob.status === "published" && doc.status !== "published") warn("published_on_unpublished", lp, `published, but it links to "${doc.id}", which is ${doc.status}`);
        if (l.inverse && (l.inverse.id === DOCUMENT_ID || doc.metadata[l.inverse.id])) {
          err("inverse_name", lp, `its inverse "${l.inverse.id}" is already a property of "${doc.id}"`);
        }
        if (l.inverse) {
          const twice = o.objects.flatMap((x) => x.links.filter((y) => y.to === l.to && y.inverse?.id === l.inverse!.id && !(x === ob && y === l)));
          if (twice.length) err("inverse_name", lp, `another link already names its inverse "${l.inverse.id}" on "${doc.id}"`);
        }
        continue;
      }
      const target = objects.get(l.to);
      if (!target) {
        err("unknown_object", lp, `links to "${l.to}", which is not in objects/ or documents/`);
        continue;
      }
      if (ob.status === "published" && target.status !== "published") warn("published_on_unpublished", lp, `published, but it links to "${l.to}", which is ${target.status}`);
      const ways = [l.match && "match", l.via && "via", l.viaFacts && "viaFacts"].filter(Boolean);
      if (ways.length !== 1) {
        err("link_kind", lp, "needs exactly one of match, via or viaFacts: true");
        continue;
      }
      if (l.match) {
        const from = ob.properties[l.match.from];
        const to = target.properties[l.match.to];
        if (!from) err("unknown_property", lp, `matches on "${l.match.from}", which is not a property of "${ob.id}"`);
        else if (propertyKind(from) !== "column") err("match_kind", lp, `matches on "${l.match.from}", which does not read a column`);
        if (!to) err("unknown_property", lp, `matches on "${l.match.to}", which is not a property of "${target.id}"`);
        else if (propertyKind(to) !== "column") err("match_kind", lp, `matches on "${l.match.to}", which does not read a column`);
        if (l.cardinality === "many_to_many") err("link_cardinality", lp, "a many-to-many link goes through a link table: use via");
      }
      if (l.via) {
        if (l.cardinality !== "many_to_many") err("link_cardinality", lp, "via is for many-to-many links");
        if (target.source !== ob.source) err("via_source", lp, `"${ob.id}" and "${target.id}" are in different sources; a link table must be in the same one`);
        if (ob.key.length !== 1 || target.key.length !== 1) err("via_key", lp, "via needs a one-property key on both sides");
        const vt = table(l.via.table);
        if (!vt) err("unknown_table", lp, `table "${l.via.table}" is not described in tables/`);
        else for (const c of [l.via.from, l.via.to]) if (!hasColumn(vt, c)) err("unknown_column", lp, `"${c}" is not a column of "${vt.name}"`);
      }
      if (l.inverse) {
        if (target.links.some((x) => x.id === l.inverse!.id) || target.properties[l.inverse.id]) {
          err("inverse_name", lp, `its inverse "${l.inverse.id}" is already a link or property of "${target.id}"`);
        }
        const twice = o.objects.flatMap((x) => x.links.filter((y) => y.to === l.to && y.inverse?.id === l.inverse!.id && !(x === ob && y === l)));
        if (twice.length) err("inverse_name", lp, `another link already names its inverse "${l.inverse.id}" on "${target.id}"`);
      }
    }

    const actionIds = new Set<string>();
    for (const a of ob.actions) {
      if (actionIds.has(a.id)) err("duplicate_action", `${path}/actions/${a.id}`, `action "${a.id}" is listed twice`);
      actionIds.add(a.id);
    }
  }
}
