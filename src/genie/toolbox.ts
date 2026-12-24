import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ToolInput, ToolName, ToolOutput } from "../contracts";
import type { GenieData } from "./messages";

type Trace = GenieData["trace"];
export type CallTool = <N extends ToolName>(name: N, input: ToolInput<N>) => Promise<ToolOutput<N>>;

function summarise(result: Record<string, unknown>): string {
  if (!result.ok) return `Refused: ${result.reason}`;
  if (Array.isArray(result.restaurants)) {
    const relaxed = (result.relaxed as string[]).length > 0 ? `, relaxed ${(result.relaxed as string[]).join(", ")}` : "";
    return `${result.restaurants.length} restaurants${relaxed}`;
  }
  if (Array.isArray(result.dishes)) return `${result.dishes.length} dishes`;
  if (result.order) return "Order placed";
  if (result.status) return String(result.status);
  const cart = result.cart as { items: unknown[]; total: number } | undefined;
  return cart ? `${cart.items.length} in cart, ₹${cart.total}` : "Done";
}

/**
 * Genie is an ordinary MCP client: same protocol, same bearer token, same rules as Claude Desktop.
 * Only the network hop is skipped, by handing requests straight to the /mcp handler.
 */
export async function connectTools(token: string, handle: (request: Request) => Promise<Response>, onTrace: (trace: Trace) => void) {
  const client = new Client({ name: "genie", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("http://genie.internal/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
    fetch: (url, init) => handle(new Request(url, init)),
  }));
  let calls = 0;
  const call: CallTool = async (name, input) => {
    const started = performance.now();
    const response = await client.callTool({ name, arguments: input });
    if (response.isError) throw new Error(`${name} failed: ${JSON.stringify(response.content)}`);
    const result = response.structuredContent as Record<string, unknown>;
    calls += 1;
    onTrace({ tool: name, input, ok: result.ok === true, summary: summarise(result), ms: Math.round(performance.now() - started) });
    return result as never;
  };
  return { call, calls: () => calls, close: () => client.close() };
}
