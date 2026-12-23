/**
 * `openmeaning mcp`: the ontology as read-only MCP tools over stdio, for any agent (Claude, ChatGPT, an in-house
 * one) to read before it writes SQL: which governed figure answers a question, what a table and its columns mean,
 * how two tables join.
 *
 * Only published objects are served unless --include-drafts; deprecated ones never are. The folder is re-read at most
 * every two seconds, so edits show up without a restart. With --db, `run_metric` runs a governed metric read-only.
 */
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  wordCoverage,
  findJoinPath,
  joinClause,
  judgeMetricRows,
  metricRunSql,
  normalize,
  relationId,
  relationsOf,
  allAliases,
  allTexts,
  type OntologyT,
  type StatusT,
} from "@open-meaning/core";
import { loadOntology } from "./files.js";
import type { Db } from "./db/index.js";

export type ToolDef = {
  name: string;
  title: string;
  description: string;
  inputSchema?: z.ZodRawShape;
  run: (args: Record<string, unknown>) => Promise<unknown>;
};

/** The ontology an agent may see: published, plus drafts when asked; never deprecated. */
export function visible(o: OntologyT, includeDrafts: boolean): OntologyT {
  const ok = (s: StatusT) => s === "published" || (includeDrafts && s === "draft");
  return {
    ...o,
    tables: o.tables.filter((t) => ok(t.status)).map((t) => ({ ...t, columns: t.columns.filter((c) => ok(c.status ?? t.status)) })),
    entities: o.entities.filter((e) => ok(e.status)),
    relations: o.relations.filter((r) => ok(r.status)),
    metrics: o.metrics.filter((m) => ok(m.status)),
  };
}

class NotFound extends Error {}

export function buildTools(load: () => Promise<OntologyT>, opts: { includeDrafts: boolean; db?: Db }): ToolDef[] {
  const get = async () => visible(await load(), opts.includeDrafts);
  const tableOf = (o: OntologyT, name: string) => o.tables.find((t) => t.name.toLowerCase() === name.toLowerCase());
  const metricsReading = (o: OntologyT, table: string) =>
    o.metrics.filter((m) => m.tables.some((t) => t.toLowerCase() === table.toLowerCase())).map((m) => ({ id: m.id, label: m.label, unit: m.unit }));

  const tools: ToolDef[] = [
    {
      name: "ontology_overview",
      title: "What this data is about",
      description:
        "Start here. The ontology's name, languages and SQL dialect, and the lists of business entities, governed metrics and tables it describes. Call it once before the other tools.",
      run: async () => {
        const o = await get();
        return {
          name: o.name,
          description: o.description,
          languages: o.languages,
          dialect: o.dialect,
          entities: o.entities.map((e) => ({ id: e.id, label: e.label, table: e.table })),
          metrics: o.metrics.map((m) => ({ id: m.id, label: m.label, unit: m.unit, scope: m.scope })),
          tables: o.tables.map((t) => ({ name: t.name, description: t.description, family: t.family })),
          note: opts.includeDrafts ? "Drafts are included: they have not been reviewed by a person." : "Only reviewed (published) definitions are shown.",
        };
      },
    },
    {
      name: "check_answerable",
      title: "Can this question be answered?",
      description:
        "Before writing SQL for a question, see what the ontology knows about it: the governed metrics, entities, tables, columns and coded values it names, in any of the ontology's languages (Thai included). answerable is yes when a governed metric is named (use get_metric and its SQL rather than writing your own), partly when only tables or columns are, no when nothing is (say so instead of guessing).",
      inputSchema: { question: z.string().min(1).max(2000) },
      run: async (a) => wordCoverage(String(a.question), await get(), { includeDrafts: opts.includeDrafts }),
    },
    {
      name: "search_terms",
      title: "Search the ontology",
      description: "Find entities, metrics, tables and columns by a word or phrase in any language: their names, labels, other names and descriptions.",
      inputSchema: { query: z.string().min(1).max(200), limit: z.number().int().min(1).max(50).optional() },
      run: async (a) => {
        const o = await get();
        const q = normalize(String(a.query));
        const hit = (texts: string[]) => texts.some((s) => normalize(s).includes(q));
        const out: Array<Record<string, unknown>> = [];
        for (const m of o.metrics) if (hit([m.id, ...allTexts(m.label), ...allAliases(m.aliases), ...allTexts(m.definition)])) out.push({ kind: "metric", id: m.id, label: m.label, unit: m.unit });
        for (const e of o.entities) if (hit([e.id, ...allTexts(e.label), ...allAliases(e.aliases), ...allTexts(e.description)])) out.push({ kind: "entity", id: e.id, label: e.label, table: e.table });
        for (const t of o.tables) {
          if (hit([t.name, ...allTexts(t.description)])) out.push({ kind: "table", name: t.name, description: t.description });
          for (const c of t.columns) {
            if (hit([c.name, ...allTexts(c.meaning), ...Object.values(c.values ?? {}).flatMap(allTexts)])) out.push({ kind: "column", table: t.name, column: c.name, meaning: c.meaning });
          }
        }
        return { results: out.slice(0, Number(a.limit ?? 20)), total: out.length };
      },
    },
    {
      name: "get_metric",
      title: "A governed metric",
      description: "The definition, scope, unit, target and SQL of a governed metric. Use its SQL as written: it is the reviewed way to compute this figure (it returns one row with a column named value; a percent is a fraction).",
      inputSchema: { id: z.string().min(1) },
      run: async (a) => {
        const m = (await get()).metrics.find((x) => x.id === a.id);
        if (!m) throw new NotFound(`no metric "${a.id}"`);
        return m;
      },
    },
    {
      name: "get_entity",
      title: "A business entity",
      description: "A business object (an agency, an order): its table, key, label column, what each column of its table means, its joins, and the metrics that read its table.",
      inputSchema: { id: z.string().min(1) },
      run: async (a) => {
        const o = await get();
        const e = o.entities.find((x) => x.id === a.id);
        if (!e) throw new NotFound(`no entity "${a.id}"`);
        return { ...e, tableDetail: tableOf(o, e.table), relations: relationsOf(o, e.table).map((r) => ({ id: relationId(r), ...r })), metrics: metricsReading(o, e.table) };
      },
    },
    {
      name: "get_table",
      title: "A table",
      description: "What a table is, what one row is, what each column means (units, codes and their meanings), its period family, its joins and the metrics that read it.",
      inputSchema: { name: z.string().min(1) },
      run: async (a) => {
        const o = await get();
        const t = tableOf(o, String(a.name));
        if (!t) throw new NotFound(`no table "${a.name}"`);
        const family = t.family ? o.tables.filter((x) => x.family?.id === t.family!.id).map((x) => ({ table: x.name, period: x.family!.period })) : undefined;
        return { ...t, ...(family ? { familyMembers: family } : {}), relations: relationsOf(o, t.name).map((r) => ({ id: relationId(r), ...r })), metrics: metricsReading(o, t.name), entities: o.entities.filter((e) => e.table.toLowerCase() === t.name.toLowerCase()).map((e) => e.id) };
      },
    },
    {
      name: "find_join_path",
      title: "How two tables join",
      description: "The shortest chain of checked joins from one table to another, and the FROM … JOIN … clause for it. Use it instead of guessing a join from column names.",
      inputSchema: { from_table: z.string().min(1), to_table: z.string().min(1) },
      run: async (a) => {
        const o = await get();
        const path = findJoinPath(o, String(a.from_table), String(a.to_table), { includeDrafts: opts.includeDrafts });
        if (!path) return { found: false, note: "No chain of described joins connects these tables." };
        return { found: true, steps: path, sql: joinClause(String(a.from_table), path, o.dialect) };
      },
    },
  ];

  if (opts.db) {
    const db = opts.db;
    tools.push({
      name: "run_metric",
      title: "Compute a governed metric",
      description: "Run a governed metric's reviewed SQL on the database (read-only) and return its value. A percent comes back as a fraction.",
      inputSchema: { id: z.string().min(1) },
      run: async (a) => {
        const m = (await get()).metrics.find((x) => x.id === a.id);
        if (!m) throw new NotFound(`no metric "${a.id}"`);
        const j = judgeMetricRows(await db.query(metricRunSql(m.sql)), m.unit);
        if (!j.ok) throw new Error(j.reason ?? "no usable value");
        return { id: m.id, label: m.label, value: j.value, unit: m.unit, ...(m.currency ? { currency: m.currency } : {}), scope: m.scope, computedAt: new Date().toISOString() };
      },
    });
  }
  return tools;
}

/** A loader that re-reads the folder at most every `ms` milliseconds. */
export function cachedLoader(dir: string, ms = 2000): () => Promise<OntologyT> {
  let at = 0;
  let current: Promise<OntologyT> | null = null;
  return () => {
    if (!current || Date.now() - at > ms) {
      at = Date.now();
      current = loadOntology(dir).then((r) => r.ontology);
      current.catch(() => {
        current = null;
      });
    }
    return current;
  };
}

export function createMcpServer(tools: ToolDef[], version: string): McpServer {
  const server = new McpServer({ name: "openmeaning", version });
  for (const t of tools) {
    server.registerTool(t.name, { title: t.title, description: t.description, ...(t.inputSchema ? { inputSchema: t.inputSchema } : {}) }, async (args: Record<string, unknown>) => {
      try {
        const result = await t.run(args ?? {});
        return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
      } catch (e) {
        return { isError: true, content: [{ type: "text" as const, text: e instanceof Error ? e.message : String(e) }] };
      }
    });
  }
  return server;
}

export async function serveStdio(tools: ToolDef[], version: string): Promise<void> {
  const server = createMcpServer(tools, version);
  await server.connect(new StdioServerTransport());
}
