import type { OnUsage } from "./fallback";
import type { GenieMetadata, ModelUsage } from "./messages";

/** Adds up what each model used in one turn. The evals compute cost from it. */
export function usageMeter() {
  const models = new Map<string, ModelUsage>();
  const onUsage: OnUsage = (model, { inputTokens, outputTokens }) => {
    const m = models.get(model) ?? { model, calls: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };
    models.set(model, {
      model, calls: m.calls + 1,
      inputTokens: m.inputTokens + (inputTokens.total ?? 0),
      cachedInputTokens: m.cachedInputTokens + (inputTokens.cacheRead ?? 0),
      outputTokens: m.outputTokens + (outputTokens.total ?? 0),
    });
  };
  const total = (key: "calls" | "inputTokens" | "cachedInputTokens" | "outputTokens") => [...models.values()].reduce((sum, m) => sum + m[key], 0);
  const metadata = (toolCalls: number): GenieMetadata => ({
    inputTokens: total("inputTokens"), cachedInputTokens: total("cachedInputTokens"), outputTokens: total("outputTokens"),
    modelCalls: total("calls"), toolCalls, models: [...models.values()],
  });
  return { onUsage, metadata };
}
