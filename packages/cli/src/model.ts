/**
 * Any OpenAI-compatible chat endpoint: OpenAI, Anthropic's compatible endpoint, Moonshot, a vLLM or Ollama server
 * running Qwen on your own machine. Plain fetch, no SDK.
 *
 * Structured output is asked for the strictest way the host accepts: a JSON schema, else a JSON object with the
 * schema in the instructions, else plain text with the schema in the instructions. The answer is parsed with zod and
 * gets one chance to repair itself. 429, 5xx and dropped connections are retried with backoff.
 *
 * The model is advisory. Whatever it proposes is checked against the data before anything is written.
 */
import { z } from "zod";

export type ModelConfig = {
  baseUrl: string;
  apiKey?: string;
  model: string;
  /** Ask a thinking model (Qwen and others served by vLLM) not to think first: much faster for short JSON answers. */
  noThinking?: boolean;
  timeoutMs: number;
  maxTokens: number;
  temperature: number;
};

export type Usage = { calls: number; inputTokens: number; outputTokens: number };
export type GenerateRequest<T> = { name: string; schema: z.ZodType<T>; system: string; prompt: string };
export type Generate = <T>(req: GenerateRequest<T>) => Promise<T>;

export class ModelError extends Error {
  constructor(message: string, public readonly status?: number) {
    super(message);
    this.name = "ModelError";
  }
}

/** Read the model settings from flags, then OPENMEANING_* variables, then OPENAI_* variables. */
export function modelConfig(flags: { baseUrl?: string; model?: string; noThinking?: boolean; timeoutMs?: number; maxTokens?: number }, env = process.env): ModelConfig {
  const baseUrl = (flags.baseUrl ?? env.OPENMEANING_BASE_URL ?? env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(baseUrl)) throw new ModelError(`the model base URL must start with http:// or https:// (got "${baseUrl}")`);
  const model = flags.model ?? env.OPENMEANING_MODEL ?? env.OPENAI_MODEL;
  if (!model) throw new ModelError("say which model to use: --model <name> or OPENMEANING_MODEL");
  const apiKey = env.OPENMEANING_API_KEY ?? env.OPENAI_API_KEY;
  return {
    baseUrl,
    ...(apiKey ? { apiKey } : {}),
    model,
    noThinking: flags.noThinking ?? /^(1|true|on|yes)$/i.test(env.OPENMEANING_NO_THINKING ?? ""),
    timeoutMs: flags.timeoutMs ?? 240000,
    maxTokens: flags.maxTokens ?? 8000,
    temperature: 0.2,
  };
}

type Mode = "json_schema" | "json_object" | "text";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Pull the JSON out of a reply: drop a <think> block and code fences, take the outermost object. */
export function extractJson(text: string): unknown {
  let t = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1]!.trim();
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("no JSON object in the reply");
  return JSON.parse(t.slice(start, end + 1));
}

/**
 * The schema as a model host is shown it: without the keywords grammar engines often do not implement
 * (`propertyNames`, which a map with string keys adds; `$schema`). The answer is still parsed with the full schema.
 */
export function forModels(schema: unknown, namesOnly = false): unknown {
  if (Array.isArray(schema)) return schema.map((s) => forModels(s));
  if (!schema || typeof schema !== "object") return schema;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) {
    // Inside `properties` and `$defs` the keys are names, not keywords: keep them all.
    if (!namesOnly && (k === "propertyNames" || k === "$schema")) continue;
    out[k] = forModels(v, !namesOnly && (k === "properties" || k === "$defs"));
  }
  return out;
}

export function openAiCompatible(cfg: ModelConfig, usage: Usage = { calls: 0, inputTokens: 0, outputTokens: 0 }): { generate: Generate; usage: Usage } {
  let mode: Mode = "json_schema";

  const call = async (messages: Array<{ role: string; content: string }>, schemaName: string, jsonSchema: unknown): Promise<string> => {
    for (let attempt = 1; ; attempt++) {
      const body: Record<string, unknown> = { model: cfg.model, messages, temperature: cfg.temperature, max_tokens: cfg.maxTokens };
      if (mode === "json_schema") body.response_format = { type: "json_schema", json_schema: { name: schemaName, schema: jsonSchema, strict: false } };
      if (mode === "json_object") body.response_format = { type: "json_object" };
      if (cfg.noThinking) body.chat_template_kwargs = { enable_thinking: false };
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), cfg.timeoutMs);
      let res: Response;
      try {
        res = await fetch(`${cfg.baseUrl}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}) },
          body: JSON.stringify(body),
          signal: ctrl.signal,
        });
      } catch (e) {
        clearTimeout(timer);
        if (attempt >= 3) throw new ModelError(`the model host did not answer: ${e instanceof Error ? e.message : String(e)}`);
        await sleep(2000 * attempt * attempt);
        continue;
      }
      clearTimeout(timer);
      const text = await res.text();
      // A host that cannot follow the schema (vLLM's grammar engine, a host without JSON mode) says so with a 400.
      if (res.status === 400 && mode !== "text" && /response_format|json_schema|json_object|guided|structured|grammar|schema/i.test(text)) {
        mode = mode === "json_schema" ? "json_object" : "text";
        continue;
      }
      if ((res.status === 429 || res.status >= 500) && attempt < 3) {
        await sleep(Number(res.headers.get("retry-after")) * 1000 || 2000 * attempt * attempt);
        continue;
      }
      if (!res.ok) throw new ModelError(`the model host answered ${res.status}: ${text.slice(0, 300)}`, res.status);
      let data: { choices?: Array<{ message?: { content?: string | null }; finish_reason?: string }>; usage?: { prompt_tokens?: number; completion_tokens?: number } };
      try {
        data = JSON.parse(text);
      } catch {
        throw new ModelError(`the model host answered with something that is not JSON: ${text.slice(0, 200)}`);
      }
      usage.calls++;
      usage.inputTokens += data.usage?.prompt_tokens ?? 0;
      usage.outputTokens += data.usage?.completion_tokens ?? 0;
      const choice = data.choices?.[0];
      if (choice?.finish_reason === "length") throw new ModelError("the answer was cut off at the token limit; raise --max-tokens or draft fewer tables at once");
      return choice?.message?.content ?? "";
    }
  };

  const generate: Generate = async <T>(req: GenerateRequest<T>): Promise<T> => {
    const jsonSchema = forModels(z.toJSONSchema(req.schema, { io: "input", unrepresentable: "any" }));
    const schemaNote = `\n\nAnswer with one JSON object only, matching this JSON Schema:\n${JSON.stringify(jsonSchema)}`;
    const messages = [
      { role: "system", content: req.system + schemaNote },
      { role: "user", content: req.prompt },
    ];
    let reply = await call(messages, req.name, jsonSchema);
    for (let repair = 0; ; repair++) {
      let problem: string;
      try {
        const parsed = req.schema.safeParse(extractJson(reply));
        if (parsed.success) return parsed.data;
        problem = parsed.error.issues.slice(0, 12).map((i) => `${i.path.join(".")}: ${i.message}`).join("\n");
      } catch (e) {
        problem = e instanceof Error ? e.message : String(e);
      }
      if (repair >= 1) throw new ModelError(`the model's answer did not fit the expected shape: ${problem.slice(0, 400)}`);
      reply = await call(
        [...messages, { role: "assistant", content: reply }, { role: "user", content: `That answer does not fit the schema:\n${problem}\nSend the corrected JSON object only.` }],
        req.name,
        jsonSchema,
      );
    }
  };

  return { generate, usage };
}
