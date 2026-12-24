import { APICallError, generateText, simulateReadableStream, stepCountIs, streamText, tool } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { AllModelsBusyError, withFallback, type FallbackOptions } from "../src/genie/fallback";
import { modelIds } from "../src/genie/model";
import { usageMeter } from "../src/genie/usage";

vi.spyOn(console, "warn").mockImplementation(() => {});

type StreamResult = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>;
type Chunk = StreamResult["stream"] extends ReadableStream<infer P> ? P : never;
const usage = (input: number, cached: number, output: number) => ({
  inputTokens: { total: input, noCache: input - cached, cacheRead: cached, cacheWrite: undefined }, outputTokens: { total: output, text: output, reasoning: undefined },
});
const httpError = (statusCode: number, responseBody = "", responseHeaders = {}) => new APICallError({ message: `HTTP ${statusCode}`, url: "", requestBodyValues: {}, statusCode, responseBody, responseHeaders });
const text = (t: string): Chunk[] => [{ type: "text-start", id: "1" }, { type: "text-delta", id: "1", delta: t }, { type: "text-end", id: "1" }];
const finish = (reason: "stop" | "tool-calls" = "stop"): Chunk => ({ type: "finish", finishReason: { unified: reason, raw: undefined }, usage: usage(10, 4, 2) });
const streamOf = (chunks: Chunk[]) => ({ stream: simulateReadableStream({ chunks, initialDelayInMs: null, chunkDelayInMs: null }) });

const good = (modelId: string) => new MockLanguageModelV4({
  modelId,
  doGenerate: async () => ({ content: [{ type: "text", text: modelId }], finishReason: { unified: "stop", raw: undefined }, usage: usage(10, 4, 2), warnings: [] }),
  doStream: async () => streamOf([...text(modelId), finish()]),
});
const bad = (modelId: string, error: unknown) => new MockLanguageModelV4({
  modelId, doGenerate: async () => { throw error; }, doStream: async () => { throw error; },
});
const chain = (models: MockLanguageModelV4[], options: Partial<FallbackOptions> = {}) => withFallback(models, { cooling: new Map(), timeoutMs: 40, ...options });
const ask = (model: ReturnType<typeof chain>, abortSignal?: AbortSignal) => generateText({ model, prompt: "hi", maxRetries: 0, abortSignal });
async function readStream(model: ReturnType<typeof chain>) {
  let out = "", error: unknown;
  for await (const part of streamText({ model, prompt: "hi", maxRetries: 0, onError: () => {} }).stream) {
    if (part.type === "text-delta") out += part.text;
    if (part.type === "error") error = part.error;
  }
  return { out, error };
}

describe("switching to the next model", () => {
  it.each([429, 500, 503, 404])("on HTTP %s, asking the first model only once", async (status) => {
    const first = bad("a", httpError(status));
    expect((await ask(chain([first, good("b")]))).text).toBe("b");
    expect((await readStream(chain([bad("a", httpError(status)), good("b")]))).out).toBe("b");
    expect(first.doGenerateCalls).toHaveLength(1);
  });
  it("on a timeout, for an answer and for a stream that never starts", async () => {
    const silent = new MockLanguageModelV4({
      modelId: "a", doGenerate: () => new Promise(() => {}),
      doStream: async () => ({ stream: new ReadableStream<Chunk>({ start: (c) => c.enqueue({ type: "stream-start", warnings: [] }) }) }),
    });
    expect((await ask(chain([silent, good("b")]))).text).toBe("b");
    expect((await readStream(chain([silent, good("b")]))).out).toBe("b");
  });
  it("on an error inside the stream before any text", async () => {
    const early = new MockLanguageModelV4({ modelId: "a", doStream: async () => streamOf([{ type: "stream-start", warnings: [] }, { type: "error", error: httpError(503) }]) });
    expect((await readStream(chain([early, good("b")]))).out).toBe("b");
  });
});

describe("not switching", () => {
  it.each([400, 401, 403])("on HTTP %s, which another model would not fix", async (status) => {
    const second = good("b");
    await expect(ask(chain([bad("a", httpError(status)), second]))).rejects.toMatchObject({ statusCode: status });
    expect(second.doGenerateCalls).toHaveLength(0);
  });
  it("after text was already streamed", async () => {
    const second = good("b");
    const breaks = new MockLanguageModelV4({ modelId: "a", doStream: async () => streamOf([...text("Hello").slice(0, 2), { type: "error", error: httpError(503) }]) });
    const { out, error } = await readStream(chain([breaks, second]));
    expect(out).toBe("Hello");
    expect(error).toMatchObject({ statusCode: 503 });
    expect(second.doStreamCalls).toHaveLength(0);
  });
  it("when the user stopped the request", async () => {
    const second = good("b");
    const stop = new AbortController();
    const waits = new MockLanguageModelV4({ modelId: "a", doGenerate: ({ abortSignal }) => new Promise((_, reject) => abortSignal!.addEventListener("abort", () => reject(abortSignal!.reason))) });
    const answer = ask(chain([waits, second], { timeoutMs: 5000 }), stop.signal);
    setTimeout(() => stop.abort(), 10);
    await expect(answer).rejects.toThrow();
    expect(second.doGenerateCalls).toHaveLength(0);
  });
});

it("does not repeat a tool call when the model fails after it", async () => {
  let added = 0, call = 0;
  const first = new MockLanguageModelV4({
    modelId: "a",
    doStream: async () => {
      if (call++ > 0) throw httpError(429);
      return streamOf([{ type: "tool-call", toolCallId: "1", toolName: "add", input: "{}" }, finish("tool-calls")]);
    },
  });
  const result = streamText({
    model: chain([first, good("b")]), prompt: "hi", maxRetries: 0, stopWhen: stepCountIs(3),
    tools: { add: tool({ inputSchema: z.object({}), execute: async () => { added += 1; return "ok"; } }) },
  });
  expect(await result.text).toBe("b");
  expect(added).toBe(1);
});

describe("cooling down", () => {
  it("skips a limited model for as long as it asked, then tries it again", async () => {
    let time = 1000;
    const first = bad("a", httpError(429, '{"error":{"details":[{"retryDelay":"55s"}]}}'));
    const model = chain([first, good("b")], { now: () => time });
    await ask(model);
    time += 54_000;
    await ask(model);
    expect(first.doGenerateCalls).toHaveLength(1);
    time += 2_000;
    await ask(model);
    expect(first.doGenerateCalls).toHaveLength(2);
  });
  it("waits as long as OpenAI says in its header", async () => {
    let time = 0;
    const first = bad("a", httpError(429, "", { "retry-after": "3" }));
    const model = chain([first, good("b")], { now: () => time });
    await ask(model);
    time = 3_001;
    await ask(model);
    expect(first.doGenerateCalls).toHaveLength(2);
  });
  it("one slow answer does not move the next user to another model, and two in a row do", async () => {
    let calls = 0;
    const { doGenerate } = good("a");
    const slowTwice = (slowOnes: number) => new MockLanguageModelV4({ modelId: "a", doGenerate: (o) => (calls++ < slowOnes ? new Promise(() => {}) : doGenerate(o)) });
    const once = chain([slowTwice(1), good("b")]);
    expect([(await ask(once)).text, (await ask(once)).text]).toEqual(["b", "a"]);
    calls = 0;
    const twice = chain([slowTwice(2), good("b")]);
    expect([(await ask(twice)).text, (await ask(twice)).text, (await ask(twice)).text]).toEqual(["b", "b", "b"]);
    expect(calls).toBe(2);
  });
  it("says how long to wait when every model is busy, and then does not call them", async () => {
    const models = [bad("a", httpError(429, '"retryDelay": "55s"')), bad("b", httpError(503))];
    const model = chain(models, { now: () => 0 });
    await expect(ask(model)).rejects.toMatchObject({ retryInSeconds: 20 });
    await expect(ask(model)).rejects.toThrow(AllModelsBusyError);
    expect(models.map((m) => m.doGenerateCalls.length)).toEqual([1, 1]);
  });
});

it("reports tokens for each model that answered", async () => {
  const meter = usageMeter();
  const cooling = new Map<string, number>();
  await ask(chain([good("a")], { cooling, onUsage: meter.onUsage }));
  await readStream(chain([bad("a", httpError(503)), good("b")], { cooling, onUsage: meter.onUsage }));
  expect(meter.metadata(3)).toEqual({
    inputTokens: 20, cachedInputTokens: 8, outputTokens: 4, modelCalls: 2, toolCalls: 3,
    models: ["a", "b"].map((model) => ({ model, calls: 1, inputTokens: 10, cachedInputTokens: 4, outputTokens: 2 })),
  });
});

describe("modelIds", () => {
  const both = { OPENAI_API_KEY: "x", GOOGLE_GENERATIVE_AI_API_KEY: "y" };
  it.each<[string, Record<string, string>, string[]]>([
    ["uses the default order", both, ["gpt-6-luna", "gpt-5.6-luna", "gemini-3.1-flash-lite"]],
    ["puts GENIE_MODEL first", { ...both, GENIE_MODEL: "gemini-3.5-flash-lite" }, ["gemini-3.5-flash-lite", "gpt-5.6-luna", "gemini-3.1-flash-lite"]],
    ["does not repeat a model", { ...both, GENIE_MODEL: "gpt-5.6-luna" }, ["gpt-5.6-luna", "gemini-3.1-flash-lite"]],
    ["skips a provider without a key", { GOOGLE_GENERATIVE_AI_API_KEY: "y" }, ["gemini-3.1-flash-lite"]],
    ["is empty without keys", {}, []],
  ])("%s", (_, env, ids) => expect(modelIds(env)).toEqual(ids));
});
