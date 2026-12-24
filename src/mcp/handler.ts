import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { Auth } from "../auth/service";
import type { Commerce } from "../commerce/service";
import { bearerToken } from "../http/bearer";
import { logError } from "../http/log";
import { MissingSettingError } from "../settings";
import { createMcpServer } from "./server";

// Browser-based clients such as MCP Inspector need CORS. Any origin is fine: only the bearer
// token grants access, and cookies are never read here.
export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id",
};

const rpcError = (status: number, message: string, headers: Record<string, string> = {}) =>
  Response.json({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }, { status, headers: { ...CORS, ...headers } });

type Services = { auth: Auth; commerce: Commerce };

/** `deps` may be a function, so that a server without its settings still answers in the form that a client can read. */
export async function handleMcp(request: Request, deps: Services | (() => Services)): Promise<Response> {
  try {
    return await answer(request, typeof deps === "function" ? deps() : deps);
  } catch (error) {
    logError("MCP request failed:", error);
    if (error instanceof MissingSettingError) return rpcError(500, "This server is not set up completely. Its owner can see in the log what is missing.");
    return rpcError(500, "Something went wrong on the server. Please try again.");
  }
}

/**
 * The protocol wants clients to accept JSON and event streams, and the SDK answers 406 without both. Every answer here is
 * JSON, so a client that accepts JSON gets what it asked for.
 * The new request is built from its parts: Next.js passes a Proxy, which `new Request(request)` refuses.
 */
async function withEventStream(request: Request): Promise<Request> {
  const accept = request.headers.get("accept") ?? "*/*";
  const json = /application\/(?:json|\*)|\*\/\*/i.test(accept), both = /application\/json/i.test(accept) && /text\/event-stream/i.test(accept);
  if (!json || both) return request;
  const headers = new Headers(request.headers);
  headers.set("accept", "application/json, text/event-stream");
  return new Request(request.url, { method: request.method, headers, body: await request.text(), signal: request.signal });
}

/** Stateless: a fresh server per request, so any serverless instance can answer. */
async function answer(request: Request, deps: Services): Promise<Response> {
  const token = bearerToken(request);
  const user = token ? await deps.auth.userFromToken(token) : null;
  if (!user) {
    return rpcError(401, "Missing, expired or revoked bearer token. POST /api/eval/token creates a test token.", {
      "WWW-Authenticate": token ? 'Bearer realm="twiggy", error="invalid_token"' : 'Bearer realm="twiggy"',
    });
  }
  if (request.method !== "POST") return rpcError(405, "This server is stateless. Use POST.", { Allow: "POST, OPTIONS" });

  const server = createMcpServer(deps.commerce, user.id);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    const response = await transport.handleRequest(await withEventStream(request));
    const headers = new Headers(response.headers);
    for (const [key, value] of Object.entries(CORS)) headers.set(key, value);
    return new Response(response.body, { status: response.status, headers });
  } finally {
    await server.close();
  }
}
