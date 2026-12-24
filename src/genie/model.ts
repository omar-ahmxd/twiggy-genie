import { google } from "@ai-sdk/google";
import { openai, type OpenAILanguageModelResponsesOptions } from "@ai-sdk/openai";
import { withFallback, type Model, type OnUsage } from "./fallback";

/* The only file that names a provider. To switch, change this list. */

const providers = {
  openai: { key: "OPENAI_API_KEY", create: (id: string): Model => openai(id) },
  google: { key: "GOOGLE_GENERATIVE_AI_API_KEY", create: (id: string): Model => google(id) },
};
const providerOf = (id: string) => (id.startsWith("gemini") ? providers.google : providers.openai);

/** First choice first. A model whose provider has no key is skipped. */
export function modelIds(env: Record<string, string | undefined> = process.env): string[] {
  const wanted = [env.GENIE_MODEL || "gpt-6-luna", "gpt-5.6-luna", "gemini-3.1-flash-lite"];
  return [...new Set(wanted)].filter((id) => env[providerOf(id).key]);
}

const cooling = new Map<string, number>(), slow = new Map<string, number>();

export function genieModel(onUsage?: OnUsage): Model {
  const ids = modelIds();
  if (ids.length === 0) throw new Error("Genie has no model: set OPENAI_API_KEY or GOOGLE_GENERATIVE_AI_API_KEY.");
  return withFallback(ids.map((id) => providerOf(id).create(id)), { cooling, slow, onUsage });
}

/**
 * Genie makes quick, short decisions, so reasoning is off. Conversations are not stored at the provider.
 * The fallback decides about trying again, so the SDK must not retry on top of it.
 */
export const CALL_OPTIONS = {
  maxRetries: 0,
  providerOptions: {
    openai: {
      store: false, reasoningEffort: "none", textVerbosity: "low", promptCacheKey: "genie",
    } satisfies OpenAILanguageModelResponsesOptions,
    google: { thinkingConfig: { thinkingLevel: "minimal" } },
  },
};
