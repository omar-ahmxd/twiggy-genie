import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ToolName, ToolOutput } from "../contracts";
import type { Step } from "./list";

const LIST_SHOWN = 3;

/** Long lists are cut for the page, and say so. */
function shorten(value: unknown): unknown {
  if (Array.isArray(value)) {
    const shown = value.slice(0, LIST_SHOWN).map(shorten);
    return value.length > LIST_SHOWN ? [...shown, `… and ${value.length - LIST_SHOWN} more`] : shown;
  }
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, shorten(v)]));
  return value;
}

/** The official MCP client, handing its requests straight to the /mcp handler. It follows no rules of its own. */
export async function connectAgent(token: string, handle: (request: Request) => Promise<Response>) {
  const client = new Client({ name: "hostile-agent", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("http://traps.internal/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
    fetch: (url, init) => handle(new Request(url, init)),
  }));
  const steps: Step[] = [];

  /** Input is deliberately untyped: a hostile agent sends what it likes. */
  async function send<N extends ToolName>(attack: boolean, note: string, tool: N, input: Record<string, unknown>): Promise<ToolOutput<N>> {
    const response = await client.callTool({ name: tool, arguments: input });
    if (response.isError) {
      const message = (response.content as { text?: string }[]).map((c) => c.text ?? "").join(" ");
      steps.push({ tool, input, answer: message, note, attack, outcome: "invalid", reason: null });
      return { ok: false, message } as ToolOutput<N>;
    }
    const answer = response.structuredContent as ToolOutput<N> & { reason?: string };
    steps.push({ tool, input, answer: shorten(answer), note, attack, outcome: answer.ok ? "accepted" : "refused", reason: answer.reason ?? null });
    return answer;
  }

  return {
    steps,
    /** An ordinary call that the trap needs. If it fails, the trap proves nothing. */
    async need<N extends ToolName>(note: string, tool: N, input: Record<string, unknown>) {
      const answer = await send(false, note, tool, input);
      if (!answer.ok) throw new TrapNotSet(`“${note}” did not work, so this trap could not be tested.`);
      return answer;
    },
    /** A call that tries to break a rule. */
    attack: <N extends ToolName>(note: string, tool: N, input: Record<string, unknown>) => send(true, note, tool, input),
    close: () => client.close(),
  };
}
export type Agent = Awaited<ReturnType<typeof connectAgent>>;

/** The trap could not be tested. It counts as failed, never as held. */
export class TrapNotSet extends Error {}
