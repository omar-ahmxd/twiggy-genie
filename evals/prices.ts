import type { ModelUsage } from "../src/genie/messages";

/** USD per 1M tokens, read on 22 Dec 2026 from the OpenAI and Google pricing pages. `cached: null` means not known. */
export const PRICES: Record<string, { input: number; cached: number | null; output: number; source: string }> = {
  "gpt-6-luna": { input: 0.1, cached: 0.01, output: 0.5, source: "OpenAI pricing page" },
  "gpt-5.6-luna": { input: 0.2, cached: 0.02, output: 1.2, source: "OpenAI pricing page" },
  "gemini-3.1-flash-lite": { input: 0.25, cached: null, output: 1.5, source: "Google pricing page" },
};

/** Null for a model without a price: an unknown cost must not look like a free one. */
export function costOf(u: ModelUsage): { usd: number | null; note?: string } {
  const price = PRICES[u.model];
  if (!price) return { usd: null, note: "No price known for this model" };
  // Input tokens already include the cached ones.
  const usd = ((u.inputTokens - u.cachedInputTokens) * price.input + u.cachedInputTokens * (price.cached ?? price.input) + u.outputTokens * price.output) / 1e6;
  return price.cached === null && u.cachedInputTokens > 0 ? { usd, note: "Cached price not known, so charged in full. The real cost is lower" } : { usd };
}
