import { createUIMessageStream, createUIMessageStreamResponse } from "ai";
import { bearerToken } from "@/http/bearer";
import { problem, readJson, sessionToken, withUser } from "@/http/api";
import { logError } from "@/http/log";
import { limitChat } from "@/http/limits";
import { handleMcp } from "@/mcp/handler";
import { services } from "@/server";
import { settings } from "@/settings";
import { textOf, type GenieMessage } from "@/genie/messages";
import { AllModelsBusyError } from "@/genie/fallback";
import { genieModel } from "@/genie/model";
import { chatRequestSchema } from "@/genie/history";
import { runTurn } from "@/genie/run";
import { connectTools } from "@/genie/toolbox";
import { usageMeter } from "@/genie/usage";
import { currentWeather } from "@/weather/weather";

export const maxDuration = 60;

export const POST = withUser(async (user, request) => {
  const { data, error } = await readJson(request, chatRequestSchema);
  if (error) return error;
  const { messages } = data;
  const last = messages[messages.length - 1];
  if (last.role !== "user" || !textOf(last)) return problem(400, "The last message must be a user message with text.");
  if (textOf(last).length > 2000) return problem(400, "Please keep messages under 2,000 characters.");
  const limited = await limitChat(request, user.id);
  if (limited) return limited;
  const token = (bearerToken(request) ?? (await sessionToken()))!;

  const stream = createUIMessageStream<GenieMessage>({
    execute: async ({ writer }) => {
      writer.write({ type: "start" });
      const meter = usageMeter();
      const tools = await connectTools(token, (r) => handleMcp(r, services()), (trace) => writer.write({ type: "data-trace", data: trace }));
      try {
        await runTurn({
          user, messages, secret: settings("CONFIRMATION_SECRET").CONFIRMATION_SECRET, model: genieModel(meter.onUsage), call: tools.call, write: writer.write.bind(writer), signal: request.signal, weather: currentWeather,
          pastOrders: await services().commerce.recentOrders(user.id, 10),
          usualOrders: () => services().commerce.recentOrders(user.id, 10, { cancelled: false }),
        });
        writer.write({ type: "finish", messageMetadata: meter.metadata(tools.calls()) });
      } finally {
        await tools.close();
      }
    },
    onError: (cause) => {
      if (cause instanceof AllModelsBusyError) return `Genie is very busy right now. Please try again in ${cause.retryInSeconds} seconds. Your cart is safe.`;
      logError("Genie turn failed:", cause);
      return "Genie could not answer just now. Your cart is safe. Please try again.";
    },
  });
  return createUIMessageStreamResponse({ stream });
});
