/**
 * What a question names in the ontology, matched word by word. `coverage()` finds a name only when the question holds
 * it whole, in order: the label "Own-Source Revenue Share FY 2569" misses "What share of our revenue comes from our
 * own sources in FY2569?" (the same words in another order), and the column `units_collected` misses "units were
 * collected". `wordCoverage()` keeps everything `coverage()` finds and adds:
 *   - governed metrics found by the word matcher (`words.ts`: Thai and Chinese split into words, English stemmed, a
 *     fiscal year named on both sides must agree, `excludes` honoured), at its usual threshold;
 *   - a column whose name's words are all in the question (a one-word name only when the word is 5 letters or more
 *     and the column is not a key: "centre" alone does not make `centre_id` the subject);
 *   - a table whose name's words are all in the question, period words aside (`revenue_monthly` is about revenue);
 *   - a table whose description, or a reviewed column meaning, shares two distinctive words with the question. Most
 *     tables have English names, so for a Thai question this is the only Thai text a table can carry. One shared word
 *     was too loose, and a word most tables use is no evidence.
 *
 * Still a check by name, not meaning: a question about a year the data lacks matches the right table all the same.
 * Pure; the statuses that count are `coverage()`'s (published, drafts on request, never deprecated).
 */
import { coverage, type Coverage, type CoverageKind, type CoverageMatch } from "./coverage.js";
import type { OntologyT, StatusT } from "./schema.js";
import { allAliases, allTexts } from "./text.js";
import { matchMetrics, tokenize } from "./words.js";

/** The metric matcher's own default (the catalog's `findMetricsForText` uses it): 0.4 found more right metrics but named one on too many decline questions. */
const METRIC_MIN_SCORE = 0.5;
/** Words of a column name that say its unit or role, not what it holds. */
const ROLE_WORDS = new Set(["id", "pct", "thb", "baht", "amt", "qty", "no", "code", "num", "flag", "date", "value", "count", "n", "is", "key"]);
const PERIOD_WORDS = new Set(["daily", "weekly", "monthly", "quarterly", "annual", "yearly"]);
const KEY = /_(id|code|no|key)$/i;
/** A one-word column name this short ("rate", "unit") names too many things to point at one column. */
const ONE_WORD_MIN = 5;

const nameWords = (name: string) => tokenize(name.replace(/[_.]+/g, " ")).filter((w) => !ROLE_WORDS.has(w) && !/^\d+$/.test(w));
const textWords = (texts: string[]) => new Set(texts.flatMap((s) => tokenize(s)).filter((w) => !/^\d+$/.test(w) && w !== "ปี"));

export function wordCoverage(question: string, o: OntologyT, opts: { includeDrafts?: boolean } = {}): Coverage {
  const core = coverage(question, o, opts);
  const usable = (s: StatusT) => s === "published" || (opts.includeDrafts === true && s === "draft");
  const matches: CoverageMatch[] = [];
  const seen = new Set<string>();
  const add = (m: CoverageMatch) => {
    if (seen.has(`${m.kind}:${m.id}`)) return;
    seen.add(`${m.kind}:${m.id}`);
    matches.push(m);
  };

  // Metrics best first, by the word score: a short alias held whole ("ยอดขาย", sales) is the weakest evidence there is,
  // and ranked first it put the all-branch total ahead of the one branch the question asked about.
  const metrics = o.metrics.filter((m) => usable(m.status)).map((m) => ({
    id: m.id, status: m.status,
    label: allTexts(m.label)[0] ?? m.id,
    aliases: [...allTexts(m.label), ...allTexts(m.shortLabel), ...allAliases(m.aliases)],
    excludes: allAliases(m.excludes),
  }));
  for (const hit of matchMetrics(metrics, question, { minScore: METRIC_MIN_SCORE })) {
    add({ kind: "metric", id: hit.metric.id, phrase: hit.matchedOn, status: hit.metric.status });
  }
  for (const m of core.matches) add(m);

  const asked = new Set(tokenize(question));
  const tables = o.tables.filter((t) => usable(t.status));
  for (const t of tables) {
    const tw = nameWords(t.name).filter((w) => !PERIOD_WORDS.has(w));
    if (tw.length && tw.some((w) => w.length >= ONE_WORD_MIN) && tw.every((w) => asked.has(w))) {
      add({ kind: "table", id: t.name, phrase: tw.join(" "), table: t.name, status: t.status });
    }
    for (const c of t.columns) {
      const status = c.status ?? t.status;
      if (!usable(status)) continue;
      const cw = nameWords(c.name);
      const only = cw.length === 1 ? cw[0] : undefined;
      const named = cw.length >= 2 ? cw.every((w) => asked.has(w)) : only !== undefined && only.length >= ONE_WORD_MIN && !KEY.test(c.name) && asked.has(only);
      if (named) add({ kind: "column", id: `${t.name}.${c.name}`, phrase: cw.join(" "), table: t.name, column: c.name, status });
    }
  }

  // A table's descriptive words: its description and the meanings of its usable columns.
  const described = tables.map((t) => ({
    t,
    words: textWords([...allTexts(t.description), ...t.columns.filter((c) => usable(c.status ?? t.status)).flatMap((c) => allTexts(c.meaning))]),
  }));
  const tablesUsing = new Map<string, number>();
  for (const d of described) for (const w of d.words) tablesUsing.set(w, (tablesUsing.get(w) ?? 0) + 1);
  const distinctive = Math.max(2, Math.floor(tables.length / 8));
  for (const { t, words } of described) {
    const shared = [...words].filter((w) => asked.has(w) && (tablesUsing.get(w) ?? 0) <= distinctive);
    if (shared.length >= 2) add({ kind: "table", id: t.name, phrase: shared.join(" "), table: t.name, status: t.status });
  }

  const ids = (k: CoverageKind) => [...new Set(matches.filter((x) => x.kind === k).map((x) => x.id))];
  const found = ids("metric");
  return {
    answerable: found.length > 0 ? "yes" : matches.length > 0 ? "partly" : "no",
    matches,
    metrics: found,
    entities: ids("entity"),
    tables: [...new Set(matches.map((x) => x.table).filter((x): x is string => !!x))],
  };
}
