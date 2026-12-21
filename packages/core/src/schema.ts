/**
 * The OpenMeaning format, version openmeaning/1.
 *
 * One schema is the source of truth: the TypeScript types, the JSON Schema in
 * spec/ (scripts/write-json-schema.mjs) and SPEC.md all follow it. An ontology
 * says what a database means:
 *
 *   tables     the physical tables, with what each column means, its unit, what its codes stand for
 *   entities   the business objects those tables hold (a budget request, an agency), with their key
 *   relations  how tables join, with the evidence that the join holds on the data
 *   metrics    governed figures: one SQL query, one row, a column named `value`
 *   objects    business object types read live from a named source, with typed properties, links and actions;
 *              what `openmeaning release` compiles for a runtime such as PureMeaning
 *
 * Every object has a status (draft, published, deprecated). A tool may propose drafts;
 * only a person publishes. Text can be one string or the same text in several languages.
 */
import { z } from "zod";

export const SPEC_VERSION = "openmeaning/1" as const;

/** A language tag: "en", "th", "zh", "pt-BR". */
export const Lang = z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, "a language tag such as en, th or pt-BR");

const PlainText = z.string().trim().min(1).max(4000);

/**
 * Text a person reads. A plain string is in the ontology's first language;
 * a map gives it in several: `{ en: Budget request, th: คำของบประมาณ }`.
 */
export const Text = z.union(
  [PlainText, z.record(Lang, PlainText).refine((m) => Object.keys(m).length > 0, "give the text in at least one language")],
  { error: "expected text, or a map of language tag to text such as { en: Budget, th: งบประมาณ } (quote a value that holds a comma)" },
).meta({ id: "Text", description: "Text in one language, or a map of language tag to text: { en: Budget, th: งบประมาณ }" });

const Phrase = z.string().trim().min(1).max(200);

/** Other names people use. A plain list is in the first language; a map gives lists per language. */
export const Aliases = z.union([z.array(Phrase).max(60), z.record(Lang, z.array(Phrase).max(60))], {
  error: "expected a list of phrases, or a map of language tag to a list of phrases",
}).meta({ id: "Aliases", description: "Other names people use: a list, or a map of language tag to a list" });

/** A stable id: lower case, digits and underscores, starting with a letter. */
export const Id = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/, "lower case letters, digits and _, starting with a letter, at most 64");

/** A table as the database names it; may be schema-qualified ("finance.budget_requests"). */
export const TableName = z.string().trim().min(1).max(200).refine((s) => !/[\r\n\0]/.test(s), "no line breaks");

export const ColumnName = z.string().trim().min(1).max(200).refine((s) => !/[\r\n\0]/.test(s), "no line breaks");

/** draft: proposed, not to be relied on. published: reviewed by a person. deprecated: kept for history, not to be used. */
export const Status = z.enum(["draft", "published", "deprecated"]);

/** defined: written by a person. suggested: drafted by a tool and checked against the data. imported: from another format. */
export const Source = z.enum(["defined", "suggested", "imported"]);

export const ColumnType = z.enum(["text", "integer", "number", "boolean", "date", "datetime", "unknown"]);

export const Unit = z.enum(["currency", "percent", "count", "days", "number"]);

/** Anything a tool needs to carry that this spec does not define, under its own name: `{ acme: { ... } }`. */
export const Extensions = z.record(z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/), z.unknown());

const IsoTime = z.string().max(40);

export const Column = z
  .object({
    name: ColumnName,
    type: ColumnType.default("unknown"),
    /** What one value of this column is, in a sentence. */
    meaning: Text.optional(),
    /** Free text unit of the stored number: "THB", "baht", "items", "km". */
    unit: z.string().trim().min(1).max(40).optional(),
    /** How a number reads when its name would mislead. A percent is stored as a fraction (0.744). */
    format: z.enum(["number", "currency", "percent"]).optional(),
    /** What a code means: `{ A: { en: Approved, th: อนุมัติ } }`. */
    values: z.record(z.string().max(200), Text).optional(),
    /** The column is a point in time a figure can be grouped or filtered by. */
    time: z.boolean().optional(),
    /** Values a tool must not send anywhere or show without care. */
    sensitivity: z.enum(["pii", "financial", "health", "secret"]).optional(),
    /** Only when it differs from the table's status, e.g. a drafted meaning on a published table. */
    status: Status.optional(),
    extensions: Extensions.optional(),
  })
  .strict();

export const Table = z
  .object({
    name: TableName,
    description: Text.optional(),
    /** What one row is: "one budget request in one fiscal year". */
    grain: Text.optional(),
    /** Tables of the same shape that differ by period: the current year, FY2568, an archive. */
    family: z.object({ id: Id, period: z.string().trim().min(1).max(40) }).strict().optional(),
    columns: z.array(Column).max(2000).default([]),
    status: Status.default("draft"),
    source: Source.default("defined"),
    extensions: Extensions.optional(),
  })
  .strict();

/** What a key check found: rows, how many distinct key values, how many rows had a null in the key. */
export const KeyEvidence = z
  .object({
    checkedAt: IsoTime,
    rows: z.number().int().nonnegative(),
    distinct: z.number().int().nonnegative(),
    nulls: z.number().int().nonnegative(),
  })
  .strict();

export const Entity = z
  .object({
    id: Id,
    label: Text,
    description: Text.optional(),
    aliases: Aliases.optional(),
    /** The table one row of which is one of these. */
    table: TableName,
    /** The column(s) that identify one row. */
    key: z.array(ColumnName).min(1).max(8),
    /** The column a person recognises it by, when not the key (a name next to a code). */
    labelColumn: ColumnName.optional(),
    evidence: KeyEvidence.optional(),
    status: Status.default("draft"),
    source: Source.default("defined"),
    version: z.number().int().positive().default(1),
    extensions: Extensions.optional(),
  })
  .strict();

const RelationEnd = z.object({ table: TableName, columns: z.array(ColumnName).min(1).max(8) }).strict();

/** What a join check found on the data. `matchRate` is the share of non-null `from` values found in `to`. */
export const RelationEvidence = z
  .object({
    checkedAt: IsoTime,
    rowsChecked: z.number().int().nonnegative(),
    matchRate: z.number().min(0).max(1),
    fromUnique: z.boolean(),
    toUnique: z.boolean(),
    sampled: z.boolean().optional(),
  })
  .strict();

export const Relation = z
  .object({
    /** Optional; when absent it is `from.table(columns)->to.table(columns)`. */
    id: z.string().trim().min(1).max(400).optional(),
    from: RelationEnd,
    to: RelationEnd,
    /** many_to_one: many `from` rows point at one `to` row. Many-to-many is not a relation; model it through its link table. */
    cardinality: z.enum(["many_to_one", "one_to_one", "one_to_many"]).default("many_to_one"),
    /** How the join reads: "submitted by". */
    label: Text.optional(),
    evidence: RelationEvidence.optional(),
    status: Status.default("draft"),
    source: Source.default("defined"),
    extensions: Extensions.optional(),
  })
  .strict();

export const MetricEvidence = z.object({ checkedAt: IsoTime, value: z.number().nullable() }).strict();

export const Metric = z
  .object({
    id: Id,
    label: Text,
    /** For a narrow card, at most about 28 characters. */
    shortLabel: Text.optional(),
    /** What the figure is, so two people mean the same thing by it. */
    definition: Text.optional(),
    aliases: Aliases.optional(),
    /** Phrases that sound like this metric but are not it. */
    excludes: Aliases.optional(),
    unit: Unit,
    /** ISO 4217 code when the unit is currency. */
    currency: z.string().regex(/^[A-Z]{3}$/).optional(),
    /** One read-only query returning exactly one row with a numeric column named `value`. A percent is a fraction (0.744). */
    sql: z.string().trim().min(1).max(20000),
    /** The tables the query reads. */
    tables: z.array(TableName).min(1).max(20),
    /** The class, year or status the figure is about: "investment budget, FY2569". */
    scope: Text.optional(),
    /** In the value's own units (a 95% target is 0.95). */
    target: z.number().optional(),
    direction: z.enum(["higher", "lower"]).optional(),
    evidence: MetricEvidence.optional(),
    status: Status.default("draft"),
    source: Source.default("defined"),
    version: z.number().int().positive().default(1),
    extensions: Extensions.optional(),
  })
  .strict();

export const Dialect = z.enum(["postgres", "mysql", "sqlite", "duckdb", "snowflake", "bigquery", "other"]);

/**
 * A place objects are read from, by name. Names and references only, never credentials: `connection` is a
 * registration a runtime resolves (an EnterpriseX Connect registration, or a local connection on a desktop).
 * The name is part of every canonical identity a runtime derives, so treat it as permanent.
 */
export const SourceDecl = z
  .object({
    kind: z.enum(["database", "documents"]).default("database"),
    dialect: Dialect.optional(),
    connection: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/, "a registration name: letters, digits, _ . -; never a URL or a password"),
    description: Text.optional(),
  })
  .strict()
  .meta({ id: "SourceDecl" });

/** The manifest file (openmeaning.yaml): what the ontology is about and in which languages. */
export const Manifest = z
  .object({
    spec: z.literal(SPEC_VERSION),
    name: z.string().trim().min(1).max(120),
    description: Text.optional(),
    /** The first is the language a plain string is in. */
    languages: z.array(Lang).min(1).max(20).default(["en"]),
    /** The SQL dialect metric queries are written in. */
    dialect: Dialect.default("other"),
    /** Named places objects are read from: `{ erp: { dialect: postgres, connection: erp-finance } }`. */
    sources: z.record(Id, SourceDecl).optional(),
    extensions: Extensions.optional(),
  })
  .strict();

/** How carefully a value is handled. Access grants can name a level instead of listing properties. */
export const Sensitivity = z.enum(["public", "internal", "confidential", "restricted"]);

/**
 * One property of an object type. Exactly one of `column` (read from the source), `money` (a decimal amount plus
 * its currency, never a float) or `fact: true` (known only from reviewed facts, so it needs a `type`).
 */
export const ObjectProperty = z
  .object({
    column: ColumnName.optional(),
    money: z
      .object({
        amount: ColumnName,
        /** The column holding an ISO 4217 code, when each row has its own currency. */
        currency: ColumnName.optional(),
        /** The one currency every row is in, when there is no currency column. */
        currencyCode: z.string().regex(/^[A-Z]{3}$/).optional(),
      })
      .strict()
      .optional(),
    fact: z.literal(true).optional(),
    type: ColumnType.optional(),
    label: Text.optional(),
    aliases: Aliases.optional(),
    /** The values a code may take, when the source uses a closed set. */
    values: z.array(z.string().max(200)).max(500).optional(),
    sensitivity: Sensitivity.default("internal"),
    /** Who wins when a verified fact and the source disagree: the source (default), or the fact. */
    authority: z.enum(["source", "ontology"]).default("source"),
  })
  .strict();

/**
 * A link from this object type to another. Exactly one of: `match` (a property on each side whose values are equal),
 * `via` (a link table in the same source, for many-to-many) or `viaFacts: true` (edges exist only as reviewed facts).
 */
export const ObjectLink = z
  .object({
    id: Id,
    to: Id,
    label: Text.optional(),
    aliases: Aliases.optional(),
    cardinality: z.enum(["many_to_one", "one_to_one", "one_to_many", "many_to_many"]).default("many_to_one"),
    match: z.object({ from: Id, to: Id }).strict().optional(),
    via: z.object({ table: TableName, from: ColumnName, to: ColumnName }).strict().optional(),
    viaFacts: z.literal(true).optional(),
    /** A name for going the other way; the release then holds both directions. */
    inverse: z.object({ id: Id, label: Text.optional(), aliases: Aliases.optional() }).strict().optional(),
  })
  .strict();

/** Something that can be done to an object. Modeled only: a runtime lists it, and runs it through an approved executor. */
export const ObjectAction = z
  .object({
    id: Id,
    label: Text.optional(),
    /** A logical capability, resolved by an administrator's registration in the runtime. */
    executor: z.string().regex(/^[a-z][a-z0-9_.-]{0,127}$/),
    approval: z.enum(["required", "none"]).default("required"),
  })
  .strict();

/** An object type: a business object read from a named source, with its key, properties, links and actions. */
export const ObjectType = z
  .object({
    id: Id,
    label: Text,
    description: Text.optional(),
    aliases: Aliases.optional(),
    /** virtual: read live from the source on every request. The others are for runtimes that keep copies. */
    storage: z.enum(["virtual", "cached", "replicated", "native"]).default("virtual"),
    /** A source named in openmeaning.yaml. */
    source: Id,
    /** The table one row of which is one object; described in tables/. */
    table: TableName,
    /** The properties that identify one object. */
    key: z.array(Id).min(1).max(8),
    /** How old a read may be before a runtime marks it stale. */
    freshnessSeconds: z.number().int().positive().max(31_536_000).optional(),
    properties: z.record(Id, ObjectProperty),
    links: z.array(ObjectLink).max(100).default([]),
    actions: z.array(ObjectAction).max(50).default([]),
    status: Status.default("draft"),
    extensions: Extensions.optional(),
  })
  .strict();

/** A metadata field of a document store, as the store names it (`title`, `signed_date`). */
const FieldName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/);

/** A document property read from the store's metadata, never from the file itself. */
export const DocumentMetadata = z
  .object({
    field: FieldName,
    type: ColumnType.optional(),
    label: Text.optional(),
    aliases: Aliases.optional(),
    sensitivity: Sensitivity.default("internal"),
  })
  .strict();

/**
 * Something a reader (a model, or a person) may propose from a document of this type. The target is
 * `<object>.<fact property>` or `<object>.<viaFacts link>` that points at this document type. Proposals become facts
 * only after a person verifies them.
 */
export const DocumentExtract = z
  .object({
    target: z.string().regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/),
    /** What to look for, in each language; given to the reader as an instruction. */
    hint: Text.optional(),
    /** For a number or integer property: the lowest and highest value a proposal may have. */
    range: z.tuple([z.number(), z.number()]).optional(),
  })
  .strict();

/**
 * A document type: documents in a documents source (contracts, purchase orders), what is known about them from the
 * store's metadata, and what may be extracted from them. It is listed and linked like an object type; its content
 * never enters the ontology or a release.
 */
export const DocumentType = z
  .object({
    id: Id,
    label: Text,
    description: Text.optional(),
    aliases: Aliases.optional(),
    /** A source of kind documents, named in openmeaning.yaml. */
    source: Id,
    /** Only documents whose metadata field has this value are of this type. */
    match: z.object({ field: FieldName, equals: z.string().min(1).max(200) }).strict().optional(),
    metadata: z.record(Id, DocumentMetadata).default({}),
    extract: z.array(DocumentExtract).max(100).default([]),
    status: Status.default("draft"),
    extensions: Extensions.optional(),
  })
  .strict();

/** The property every document type has: the store's id of the document. */
export const DOCUMENT_ID = "document_id";

/** A whole ontology in one document (the bundle form; on disk it is one file per object). */
export const Ontology = Manifest.extend({
  tables: z.array(Table).default([]),
  entities: z.array(Entity).default([]),
  relations: z.array(Relation).default([]),
  metrics: z.array(Metric).default([]),
  objects: z.array(ObjectType).default([]),
  documents: z.array(DocumentType).default([]),
}).strict();

export type LangT = z.infer<typeof Lang>;
export type TextT = z.infer<typeof Text>;
export type AliasesT = z.infer<typeof Aliases>;
export type StatusT = z.infer<typeof Status>;
export type SourceT = z.infer<typeof Source>;
export type ColumnTypeT = z.infer<typeof ColumnType>;
export type UnitT = z.infer<typeof Unit>;
export type DialectT = z.infer<typeof Dialect>;
export type ColumnT = z.infer<typeof Column>;
export type TableT = z.infer<typeof Table>;
export type EntityT = z.infer<typeof Entity>;
export type RelationT = z.infer<typeof Relation>;
export type MetricT = z.infer<typeof Metric>;
export type ManifestT = z.infer<typeof Manifest>;
export type OntologyT = z.infer<typeof Ontology>;
export type SourceDeclT = z.infer<typeof SourceDecl>;
export type SensitivityT = z.infer<typeof Sensitivity>;
export type ObjectPropertyT = z.infer<typeof ObjectProperty>;
export type ObjectLinkT = z.infer<typeof ObjectLink>;
export type ObjectActionT = z.infer<typeof ObjectAction>;
export type ObjectTypeT = z.infer<typeof ObjectType>;
export type DocumentTypeT = z.infer<typeof DocumentType>;
export type DocumentExtractT = z.infer<typeof DocumentExtract>;
export type KeyEvidenceT = z.infer<typeof KeyEvidence>;
export type RelationEvidenceT = z.infer<typeof RelationEvidence>;
export type MetricEvidenceT = z.infer<typeof MetricEvidence>;

/** The id a relation goes by: its own, or `from.table(a,b)->to.table(c,d)`. */
export function relationId(r: Pick<RelationT, "id" | "from" | "to">): string {
  return r.id ?? `${r.from.table}(${r.from.columns.join(",")})->${r.to.table}(${r.to.columns.join(",")})`;
}

/** Parse a bundle; throws a ZodError with every problem. */
export function parseOntology(input: unknown): OntologyT {
  return Ontology.parse(input);
}
