import { APICallError, type LanguageModel } from "ai";

export type Model = Extract<LanguageModel, { specificationVersion: "v4" }>;
type StreamResult = Awaited<ReturnType<Model["doStream"]>>;
type Usage = Awaited<ReturnType<Model["doGenerate"]>>["usage"];
export type OnUsage = (modelId: string, usage: Usage) => void;
type Part = StreamResult["stream"] extends ReadableStream<infer P> ? P : never;

/** Every model is rate limited or down. Carries how long to wait, so the user can be told. */
export class AllModelsBusyError extends Error {
  constructor(readonly retryInSeconds: number, cause?: unknown) {
    super(`All models are busy. Retry in ${retryInSeconds} s.`, { cause });
  }
}
class ModelTimeoutError extends Error {}

/** One slow answer is no outage. Only the second within this time pauses the model, because the pause holds for every user. */
const SLOW_TWICE_MS = 60_000;

/** How long to leave a model alone after this error, or null if another model would not help. */
function cooldownMs(error: unknown): number | null {
  if (error instanceof ModelTimeoutError) return 20_000;
  if (!APICallError.isInstance(error)) return null;
  if (error.statusCode === 429) {
    const seconds = /"retryDelay":\s*"([\d.]+)s"/.exec(error.responseBody ?? "")?.[1] ?? /^[\d.]+$/.exec(error.responseHeaders?.["retry-after"] ?? "")?.[0]; // Google, OpenAI
    return seconds ? Math.ceil(Number(seconds)) * 1000 : 30_000;
  }
  if (error.statusCode === 404) return 10 * 60_000; // preview models get retired
  if (error.statusCode === undefined || error.statusCode === 408 || error.statusCode >= 500) return 20_000;
  return null;
}

const CONTENT = new Set(["text-delta", "tool-input-start", "tool-call", "finish"]);

/** Reads until the model has really started to answer. Nothing has been shown to the user before that. */
async function startOf(stream: ReadableStream<Part>, onFinish: (usage: Usage) => void) {
  const reader = stream.getReader();
  const head: Part[] = [];
  const pass = (part: Part) => { if (part.type === "finish") onFinish(part.usage); return part; };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value.type === "error") throw value.error;
    head.push(pass(value));
    if (CONTENT.has(value.type)) break;
  }
  return new ReadableStream<Part>({
    start(controller) { for (const part of head) controller.enqueue(part); },
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) controller.close(); else controller.enqueue(pass(value));
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

export type FallbackOptions = {
  cooling: Map<string, number>; // model id -> time until which it is skipped; shared between turns
  slow?: Map<string, number>; // model id -> time of its last timeout; shared too
  timeoutMs?: number;
  now?: () => number;
  onUsage?: OnUsage;
};

/**
 * One model made of several: the first that answers wins. Each request to a model is a single step
 * of a turn, so switching repeats only that request, never a tool call or text already shown.
 */
export function withFallback(models: Model[], { cooling, slow = new Map(), timeoutMs = 5_000, now = Date.now, onUsage }: FallbackOptions): Model {
  async function firstToAnswer<T>(userSignal: AbortSignal | undefined, ask: (model: Model, signal: AbortSignal) => PromiseLike<T>): Promise<T> {
    let lastError: unknown;
    for (const model of models) {
      if ((cooling.get(model.modelId) ?? 0) > now()) continue;
      const timeout = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tooSlow = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const error = new ModelTimeoutError(`${model.modelId} did not answer in ${timeoutMs} ms`);
          reject(error);
          timeout.abort(error);
        }, timeoutMs);
      });
      try {
        return await Promise.race([ask(model, userSignal ? AbortSignal.any([userSignal, timeout.signal]) : timeout.signal), tooSlow]);
      } catch (error) {
        const pause = userSignal?.aborted ? null : cooldownMs(error);
        if (pause === null) throw error;
        lastError = error;
        if (error instanceof ModelTimeoutError) {
          const isFirst = now() - (slow.get(model.modelId) ?? -Infinity) > SLOW_TWICE_MS;
          slow.set(model.modelId, now());
          if (isFirst) { console.warn(`Genie: ${model.modelId} was too slow once`); continue; }
        }
        console.warn(`Genie: ${model.modelId} unavailable (${APICallError.isInstance(error) ? error.statusCode : "timeout"}), paused for ${pause / 1000} s`);
        cooling.set(model.modelId, now() + pause);
      } finally {
        clearTimeout(timer);
      }
    }
    const soonest = Math.min(...models.map((m) => cooling.get(m.modelId) ?? 0));
    throw new AllModelsBusyError(Math.max(1, Math.ceil((soonest - now()) / 1000)), lastError);
  }

  return {
    specificationVersion: "v4",
    provider: "genie-fallback",
    modelId: models.map((m) => m.modelId).join(" > "),
    supportedUrls: models[0].supportedUrls,
    doGenerate: (options) => firstToAnswer(options.abortSignal, async (model, abortSignal) => {
      const result = await model.doGenerate({ ...options, abortSignal });
      onUsage?.(model.modelId, result.usage);
      return result;
    }),
    doStream: (options) => firstToAnswer(options.abortSignal, async (model, abortSignal) => {
      const result = await model.doStream({ ...options, abortSignal });
      return { ...result, stream: await startOf(result.stream, (usage) => onUsage?.(model.modelId, usage)) };
    }),
  };
}
