import { afterEach, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { z } from "zod";
import { ModelError, extractJson, modelConfig, openAiCompatible } from "../src/model.js";

type Body = { response_format?: { type: string }; messages: Array<{ role: string; content: string }>; chat_template_kwargs?: unknown };
let server: http.Server | undefined;
afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

/** A fake OpenAI-compatible host: `reply` decides each answer from the request body. */
async function fakeHost(reply: (body: Body, n: number) => { status?: number; content?: string; raw?: string }): Promise<{ url: string; bodies: Body[] }> {
  const bodies: Body[] = [];
  server = http.createServer((req, res) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      const body = JSON.parse(data) as Body;
      bodies.push(body);
      const r = reply(body, bodies.length);
      res.writeHead(r.status ?? 200, { "content-type": "application/json" });
      res.end(r.raw ?? JSON.stringify({ choices: [{ message: { content: r.content ?? "" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
    });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
  return { url: `http://127.0.0.1:${(server!.address() as AddressInfo).port}/v1`, bodies };
}

const Answer = z.object({ total: z.number() });
const cfg = (baseUrl: string) => ({ baseUrl, model: "test", timeoutMs: 5000, maxTokens: 100, temperature: 0 });

describe("model client", () => {
  it("falls back from json_schema to json_object to text when the host refuses structured output", async () => {
    const host = await fakeHost((b) => (b.response_format ? { status: 400, raw: JSON.stringify({ error: { message: `response_format ${b.response_format.type} is not supported` } }) } : { content: '<think>adding</think>```json\n{"total": 3}\n```' }));
    const { generate, usage } = openAiCompatible(cfg(host.url));
    expect(await generate({ name: "t", schema: Answer, system: "s", prompt: "p" })).toEqual({ total: 3 });
    expect(host.bodies.map((b) => b.response_format?.type ?? "text")).toEqual(["json_schema", "json_object", "text"]);
    expect(usage).toEqual({ calls: 1, inputTokens: 10, outputTokens: 5 });
  });

  it("gives a wrong answer one chance to repair itself", async () => {
    const host = await fakeHost((_b, n) => ({ content: n === 1 ? '{"total": "three"}' : '{"total": 3}' }));
    const { generate } = openAiCompatible(cfg(host.url));
    expect(await generate({ name: "t", schema: Answer, system: "s", prompt: "p" })).toEqual({ total: 3 });
    expect(host.bodies[1]!.messages.at(-1)!.content).toContain("does not fit the schema");
  });

  it("stops after the repair, and says why", async () => {
    const host = await fakeHost(() => ({ content: "no idea" }));
    const { generate } = openAiCompatible(cfg(host.url));
    await expect(generate({ name: "t", schema: Answer, system: "s", prompt: "p" })).rejects.toThrow(ModelError);
    expect(host.bodies).toHaveLength(2);
  });

  it("retries a busy host, and asks a thinking model not to think when told", async () => {
    const host = await fakeHost((_b, n) => (n === 1 ? { status: 503, raw: "busy" } : { content: '{"total": 1}' }));
    const { generate } = openAiCompatible({ ...cfg(host.url), noThinking: true });
    expect(await generate({ name: "t", schema: Answer, system: "s", prompt: "p" })).toEqual({ total: 1 });
    expect(host.bodies[1]!.chat_template_kwargs).toEqual({ enable_thinking: false });
  }, 15000);

  it("reads settings from flags, then OPENMEANING_*, then OPENAI_*", () => {
    expect(modelConfig({}, { OPENAI_MODEL: "a", OPENMEANING_MODEL: "b", OPENAI_BASE_URL: "http://x/v1/" })).toMatchObject({ model: "b", baseUrl: "http://x/v1" });
    expect(modelConfig({ model: "c" }, { OPENMEANING_MODEL: "b" }).model).toBe("c");
    expect(() => modelConfig({}, {})).toThrow(/which model/);
    expect(() => modelConfig({ model: "m", baseUrl: "file:///etc" }, {})).toThrow(/http/);
  });

  it("pulls JSON out of a chatty reply", () => {
    expect(extractJson('Sure! {"a": {"b": 1}} Hope that helps.')).toEqual({ a: { b: 1 } });
    expect(() => extractJson("nothing here")).toThrow();
  });
});

describe("the schema a model host is shown", () => {
  it("leaves out keywords grammar engines do not implement, never a field of that name", async () => {
    const { forModels } = await import("../src/model.js");
    const schema = z.toJSONSchema(z.object({ label: z.record(z.string(), z.string()), propertyNames: z.string() }), { io: "input" });
    const shown = forModels(schema) as { properties: Record<string, Record<string, unknown>> };
    expect((schema as typeof shown).properties.label).toHaveProperty("propertyNames");
    expect(shown.properties.label).not.toHaveProperty("propertyNames");
    expect(shown.properties.label).toHaveProperty("additionalProperties");
    expect(shown).not.toHaveProperty("$schema");
    expect(shown.properties).toHaveProperty("propertyNames");
  });

  it("steps down when vLLM's grammar engine refuses the schema", async () => {
    const host = await fakeHost((b) => (b.response_format?.type === "json_schema" ? { status: 400, raw: JSON.stringify({ error: { message: 'Grammar error: Unimplemented keys: ["propertyNames"]' } }) } : { content: '{"total": 2}' }));
    const { generate } = openAiCompatible(cfg(host.url));
    expect(await generate({ name: "t", schema: Answer, system: "s", prompt: "p" })).toEqual({ total: 2 });
    expect(host.bodies.map((b) => b.response_format?.type)).toEqual(["json_schema", "json_object"]);
  });
});
