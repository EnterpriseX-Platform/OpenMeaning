/**
 * Matching text to a name word by word. Pure (no database, no model): the same matcher serves `wordCoverage` (which
 * metrics, tables and columns a question names), and anything else that has to decide whether two short texts are the
 * same figure.
 *
 * A text is split into words (Thai and Chinese through Intl.Segmenter, English by letters with a light stem), a
 * name's labels and aliases are compared the same way, and the best of them scores the metric. Three guards keep a
 * close name from capturing a different figure: a fiscal year written on both sides must be the same one, a "not"
 * must be on both sides or neither ("ตัดได้" is not "ตัดไม่ได้"), and a long text (a paragraph) must carry the whole
 * alias rather than share a word with it. The words of a question ("how many", "กี่", "多少") never match.
 *
 * This is the matcher Curf runs in production; it is kept here so the open tools answer the same way.
 */

export type WordMatchable = {
  label: string; aliases: string[]; labelI18n?: Record<string, string>; shortLabel?: Record<string, string>;
  /** Phrases that, present in the text, say it is NOT this metric ("all methods" for a metric about e-bidding only). */
  excludes?: string[];
};

const STOP = new Set([
  "the", "and", "for", "per", "vs", "of", "in", "to", "as", "a", "an", "by", "with", "on", "at", "or", "each", "its",
  "our", "from", "than", "that", "this", "is", "are", "be", "all", "total", "fy", "target", "rate", "ratio",
  "ของ", "และ", "ที่", "ใน", "เป็น", "การ", "ความ", "จาก", "ต่อ", "กับ", "อัตรา",
]);

/**
 * The words of a question, not of a figure. They never match: an alias written as a question ("how many communities")
 * otherwise matched every "how many …" question on "how" and "many" (tm05, about months of reserves, named the community
 * count). They still count towards how long the text is, so a question is scored as the same kind of text as before
 * (`LONG_TEXT`). "เท่าไหร่" is segmented "เท่า|ไหร่", and "เท่า" alone is a word. "มี" (there is) is part of the question
 * only right before one of these ("มีกี่ชุมชน", "มีเท่าไร"); in a label ("ที่มีผู้เสนอราคา") it stays a word.
 */
const QUESTION = new Set([
  "how", "many", "much", "what", "which", "who", "whose", "when", "where", "why", "do", "does", "did", "was", "were",
  "there", "we", "have", "has", "had",
  "กี่", "เท่าไร", "ไหร่", "อะไร", "ไหน", "ใด", "บ้าง",
  "多少", "多少个", "什么", "哪", "哪个", "哪些", "几", "几个", "是否", "吗",
]);

const THAI_RUN = /[฀-๿]+/u;
const HAN_RUN = /[㐀-鿿]+/u;
const RUNS = /[฀-๿]+|[㐀-鿿]+|[\p{L}\p{M}\p{N}%]+/gu;

let thSeg: Intl.Segmenter | null | undefined;
let zhSeg: Intl.Segmenter | null | undefined;
function segmenter(kind: "th" | "zh"): Intl.Segmenter | null {
  try {
    if (kind === "th") return (thSeg ??= new Intl.Segmenter("th", { granularity: "word" }));
    return (zhSeg ??= new Intl.Segmenter("zh", { granularity: "word" }));
  } catch {
    return kind === "th" ? (thSeg = null) : (zhSeg = null);
  }
}

/**
 * A plural and its singular must stem alike: "es" comes off only after s, x, z, ch or sh ("taxes" -> "tax"), otherwise
 * just the "s" ("reserves" -> "reserve", as "reserve" stays), and never from "ss", "us" or "is" ("business", "status",
 * "basis"). Stripping "es" from every word made "reserves" "reserv", which "reserve" never matched.
 */
function stemEnglish(w: string): string {
  if (!/^[a-z]+$/.test(w) || w.length <= 4) return w;
  const s = w.endsWith("ies") ? `${w.slice(0, -3)}y`
    : /(?:s|x|z|ch|sh)es$/.test(w) ? w.slice(0, -2)
    : /(?:ing|ed)$/.test(w) ? w.replace(/(?:ing|ed)$/, "")
    : /[^siu]s$/.test(w) ? w.slice(0, -1)
    : w;
  return s.length >= 3 ? s : w;
}

/**
 * Words that make a figure its opposite: "ตัดได้" (can be cut) and "ตัดไม่ได้" (cannot be cut) share every other word,
 * so do "passed screening" and "not passed". Like a year, a negation guards a match and never makes one (`nameScore`).
 * Single Chinese characters are kept for this ("未", "不"); other one-letter words are dropped.
 */
const NEGATION = new Set(["not", "non", "without", "never", "cannot", "ไม่", "มิ", "มิได้", "不", "未", "无", "非", "没有", "不可", "不能", "不足"]);

/** The comparable words of a text: lower-cased, stemmed, stop words, question words and punctuation gone. */
export function tokenize(text: string): string[] {
  return scan(text).tokens;
}

/** `tokenize`, and how many question words it dropped. */
function scan(text: string): { tokens: string[]; asked: number } {
  const out: string[] = [];
  let asked = 0, prev = "";
  // "FY2569" and "ปีงบ2569" carry the year as a word of its own.
  const normalized = String(text ?? "").normalize("NFKC").replace(/ํา/g, "ำ").toLowerCase().replace(/(\p{L})(\d{4})(?!\d)/gu, "$1 $2");
  for (const run of normalized.match(RUNS) ?? []) {
    const seg = THAI_RUN.test(run) ? segmenter("th") : HAN_RUN.test(run) ? segmenter("zh") : null;
    const words = seg
      ? [...seg.segment(run)].filter((s) => s.isWordLike).map((s) => s.segment)
      : [run];
    for (let i = 0; i < words.length; i++) {
      const t = stemEnglish(words[i]!);
      const before = prev;
      prev = t;
      if (t.length < 2 && !/^\d$/.test(t) && !NEGATION.has(t)) continue;
      if (STOP.has(t)) continue;
      // "เกินเพดานหรือไม่" and "whether or not": the "not" of a question, not of a figure.
      if (QUESTION.has(t) || (NEGATION.has(t) && (before === "หรือ" || before === "or")) || (t === "มี" && QUESTION.has(words[i + 1] ?? ""))) {
        asked++;
        continue;
      }
      out.push(t);
    }
  }
  return { tokens: out, asked };
}

const YEAR = /^(?:25|20)\d{2}$/;
/** Words that carry no measure: a number, or the word for a year. */
const TIME_WORDS = new Set(["ปี", "year"]);
const isWord = (t: string) => !/^\d+$/.test(t) && !TIME_WORDS.has(t);
const yearsOf = (tokens: string[]) => new Set(tokens.filter((t) => YEAR.test(t)));

/** Strings a metric answers to: its label, its per-language labels and its aliases. */
export function candidateNames(m: WordMatchable): string[] {
  return [...new Set([m.label, ...Object.values(m.labelI18n ?? {}), ...Object.values(m.shortLabel ?? {}), ...m.aliases].map((s) => String(s ?? "").trim()).filter(Boolean))];
}

/** Longer than this many words, the text is a paragraph: containment decides, not a name-to-name comparison. */
const LONG_TEXT = 9;

/**
 * 0..1 — how much `text` is `name`. A name-to-name comparison is the F-measure
 * of shared words (a label that drops the metric's scope word scores lower
 * than one that keeps it); inside a long text it is the share of the alias's
 * words present, for an alias of at least two words (written words, or three segmented ones).
 */
export function nameScore(textTokens: string[], nameTokens: string[], nameWordCount = nameTokens.length, textLength = textTokens.length): number {
  if (textTokens.length === 0 || nameTokens.length === 0) return 0;
  const ty = yearsOf(textTokens), ny = yearsOf(nameTokens);
  if (ty.size && ny.size && ![...ty].some((y) => ny.has(y))) return 0;
  // "Not" on one side only is the opposite figure. Inside a long text the "not" may belong to another sentence, so there
  // only a negated name is held to it.
  const textNot = textTokens.some((t) => NEGATION.has(t)), nameNot = nameTokens.some((t) => NEGATION.has(t));
  if (nameNot !== textNot && (nameNot || textLength <= LONG_TEXT)) return 0;
  // A year and a negation guard (above) but never match: "FY2569" shared by two names says nothing about what they measure.
  const counts = (t: string) => !YEAR.test(t) && !NEGATION.has(t);
  const textSet = new Set(textTokens.filter(counts)), nameSet = new Set(nameTokens.filter(counts));
  if (textSet.size === 0 || nameSet.size === 0) return 0;
  let shared = 0, sharedWords = 0;
  for (const t of nameSet) if (textSet.has(t)) { shared++; if (isWord(t)) sharedWords++; }
  if (shared === 0) return 0;
  // A bare number or "year" in common ("4 and 5 ... year" against "retire within 5 years") names no figure.
  if (sharedWords === 0) return 0;
  // A name of one word ("collection rate" once "rate" is a stop word) is weak evidence: another word beside it
  // ("average collection rate") makes the text a different figure, the way a long text must carry the whole alias.
  const nameWords = [...nameSet].filter(isWord).length, textWords = [...textSet].filter(isWord).length;
  if (nameWords === 1 && textWords > 1) return 0;
  const recall = shared / nameSet.size;
  // A Thai word the segmenter splits in two ("น้ำท่วม") is still one word: alone inside a long text it names no figure.
  if (textLength > LONG_TEXT) return nameSet.size >= 2 && (nameWordCount >= 2 || nameSet.size >= 3) ? recall * 0.95 : 0;
  const precision = shared / textSet.size;
  const f = (2 * precision * recall) / (precision + recall);
  // Over 40% of the text's words are not the metric's: a narrower figure ("flood complaints" against "complaints"), not the metric.
  return precision < 0.6 ? f * 0.8 : f;
}

/** Does the text contain every word of one of the metric's `excludes` phrases? */
function excluded(textTokens: string[], excludes: string[] | undefined): boolean {
  if (!excludes?.length) return false;
  const have = new Set(textTokens);
  return excludes.some((phrase) => {
    const t = tokenize(phrase);
    return t.length > 0 && t.every((w) => have.has(w));
  });
}

export type WordMatch<M> = { metric: M; score: number; matchedOn: string };

/** Every metric the text names at `minScore` or better, best first. */
export function matchMetrics<M extends WordMatchable>(
  metrics: M[],
  text: string,
  opts: { minScore?: number; limit?: number } = {},
): Array<WordMatch<M>> {
  const minScore = opts.minScore ?? 0.5;
  const { tokens: textTokens, asked } = scan(text);
  if (textTokens.length === 0) return [];
  const textLength = textTokens.length + asked;
  const out: Array<WordMatch<M>> = [];
  const askedYears = yearsOf(textTokens);
  for (const metric of metrics) {
    // The metric is about the years its names say: a text about another year is about another figure, whatever alias it shares.
    const metricYears = yearsOf(candidateNames(metric).flatMap(tokenize));
    if (askedYears.size && metricYears.size && ![...askedYears].some((y) => metricYears.has(y))) continue;
    if (excluded(textTokens, metric.excludes)) continue;
    let best = 0, matchedOn = "";
    for (const name of candidateNames(metric)) {
      const sc = nameScore(textTokens, tokenize(name), name.trim().split(/\s+/).length, textLength);
      if (sc > best) { best = sc; matchedOn = name; }
    }
    if (best >= minScore) out.push({ metric, score: Math.round(best * 1000) / 1000, matchedOn });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, opts.limit ?? 8);
}
