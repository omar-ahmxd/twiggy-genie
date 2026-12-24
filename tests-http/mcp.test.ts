import { readFileSync } from "node:fs";
import { request } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { age, api, assertNoLeak, DISHES, evalToken, findDish, PLAIN, server, signUp, type Json } from "./helpers";

const TOOLS = ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"];
const clients: Client[] = [];
afterAll(() => Promise.all(clients.map((c) => c.close())));

async function connect(token: string) {
  const client = new Client({ name: "http-suite", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  clients.push(client);
  const { tools } = await client.listTools(); // from here on the client checks every result against its output schema
  const raw = async (name: string, args: object = {}): Promise<Json> => {
    const result = await client.callTool({ name, arguments: args as Record<string, unknown> });
    assertNoLeak(JSON.stringify(result));
    return result;
  };
  const call = async (name: string, args: object = {}): Promise<Json> => {
    const result = await raw(name, args);
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
    return result.structuredContent;
  };
  return { client, tools, raw, call };
}

const HEADERS = { Accept: "application/json, text/event-stream" };
const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
const post = (options: object = {}) => api("/mcp", { body: list, headers: HEADERS, ...options });

type Raw = { method?: string; token?: string; accept: string | null; body?: string; chunked?: boolean };
/** `fetch` always adds an Accept header and a length, so this goes without them. */
const raw = ({ method = "POST", token, accept, body, chunked = false }: Raw) => new Promise<{ status: number; sent: string[]; type: string; challenge?: string; text: string }>((resolve, reject) => {
  const sending = request(`${server.url}/mcp`, { method, headers: {
    ...(accept !== null && { Accept: accept }), ...(token && { Authorization: `Bearer ${token}` }),
    ...(body !== undefined && { "Content-Type": "application/json", ...(!chunked && { "Content-Length": Buffer.byteLength(body) }) }),
  } }, (reply) => {
    let text = "";
    reply.on("data", (d) => { text += d; }).on("error", reject)
      .on("end", () => resolve({ status: reply.statusCode!, sent: sending.getHeaderNames(), type: reply.headers["content-type"] ?? "", challenge: reply.headers["www-authenticate"], text }));
  }).on("error", reject);
  if (body !== undefined) sending.write(body);
  sending.end();
});

// Next.js hands a route a Proxy around the request. Copying it once made every call fail, on a build only.
describe.each<[string, string | null]>([
  ["Accept application/json, text/event-stream", "application/json, text/event-stream"], ["Accept application/json", "application/json"], ["Accept */*", "*/*"], ["no Accept header", null],
])("/mcp with %s", (_, accept) => {
  it.each([false, true])("starts, lists and runs all eight tools, body in chunks: %s", async (chunked) => {
    const token = await evalToken();
    const rpc = async (method: string, params: object = {}): Promise<Json> => {
      const { status, sent, type, text } = await raw({ token, accept, chunked, body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }) });
      expect([sent.includes("accept"), sent.includes("content-length")]).toEqual([accept !== null, !chunked]);
      expect(status, `${method}: ${text}`).toBe(200);
      expect(type).toMatch(/^application\/json/);
      const body = JSON.parse(text) as Json;
      expect(body, method).toMatchObject({ jsonrpc: "2.0", id: 7, result: expect.anything() });
      return body.result;
    };
    expect((await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } })).serverInfo.name).toBe("twiggy");
    expect((await rpc("tools/list")).tools.map((t: Json) => t.name).sort()).toEqual([...TOOLS].sort());
    const used: string[] = [];
    const call = async (name: string, args: object = {}): Promise<Json> => {
      const result = await rpc("tools/call", { name, arguments: args });
      expect(result.isError, `${name}: ${JSON.stringify(result)}`).toBeFalsy();
      used.push(name);
      return result.structuredContent;
    };
    expect((await call("search_restaurants", { query: "dosa" })).restaurants.length).toBeGreaterThan(0);
    expect((await call("get_menu", { restaurant_id: PLAIN.restaurant_id })).dishes.length).toBeGreaterThan(0);
    expect(await call("add_to_cart", { dish_id: PLAIN.id })).toMatchObject({ ok: true });
    expect(await call("view_cart")).toMatchObject({ cart: { total: PLAIN.price } });
    const { confirmation_id } = await call("preview_order");
    const { order } = await call("place_order", { confirmation_id });
    expect(await call("track_order", { order_id: order.id })).toMatchObject({ order_id: order.id, status: "PLACED" });
    expect(await call("cancel_order", { order_id: order.id })).toMatchObject({ ok: true, status: "CANCELLED" });
    expect(used.sort()).toEqual([...TOOLS].sort());
  });
  it("answers everything else with the right status, and logs no error", async () => {
    const before = readFileSync(server.log, "utf8").split("MCP request failed").length;
    const token = await evalToken();
    expect((await raw({ token, accept, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) })).status).toBe(202);
    for (const method of ["GET", "DELETE"]) expect((await raw({ method, token, accept })).status, method).toBe(405);
    for (const method of ["GET", "POST", "DELETE"]) expect(await raw({ method, accept, ...(method === "POST" && { body: "{}" }) }), method).toMatchObject({ status: 401, challenge: expect.stringMatching(/^Bearer/) });
    expect((await raw({ token: "nope", accept, body: "{}" })).status).toBe(401);
    for (const body of ["", "{"]) expect((await raw({ token, accept, body })).status, `"${body}"`).toBe(400);
    expect(readFileSync(server.log, "utf8").split("MCP request failed").length).toBe(before);
  });
});
it.each(["text/html", "text/event-stream"])("/mcp answers 406 to a client that accepts only %s", async (accept) => {
  expect((await raw({ token: await evalToken(), accept, body: "{}" })).status).toBe(406);
});

describe("the eight tools over a socket", () => {
  it("are listed with strict input schemas and no way to name a user, an address or a yes", async () => {
    const { tools, client } = await connect(await evalToken());
    expect(client.getServerVersion()).toMatchObject({ name: "twiggy" });
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOLS].sort());
    for (const tool of tools) {
      expect(tool.inputSchema.additionalProperties, tool.name).toBe(false);
      expect(tool.outputSchema, tool.name).toBeDefined();
      expect(Object.keys(tool.inputSchema.properties ?? {}).join()).not.toMatch(/user|address|confirmed|allerg|diet/i);
    }
  });
  it("complete an order, and REST shows the same state", async () => {
    const token = await evalToken({ diet: "veg", allergens: ["peanut"], budget: 400, address: "9 Socket Lane" });
    const { call } = await connect(token);
    expect((await call("search_restaurants", { query: "paneer", limit: 3 })).restaurants.length).toBeGreaterThan(0);
    expect((await call("get_menu", { restaurant_id: PLAIN.restaurant_id })).dishes[0].orderable).toBe(true);
    const added = await call("add_to_cart", { dish_id: PLAIN.id });
    expect(added).toMatchObject({ ok: true, cart: { total: PLAIN.price } });
    expect(await call("view_cart")).toEqual((await api("/api/cart", { token })).body);
    const seen = await call("preview_order");
    expect(seen).toMatchObject({ ok: true, delivery_address: "9 Socket Lane", will_require_reconfirmation: false });
    const placed = await call("place_order", { confirmation_id: seen.confirmation_id, idempotency_key: "a" });
    expect(placed).toMatchObject({ ok: true, replayed: false, order: { status: "PLACED", total: PLAIN.price } });
    expect(await call("track_order")).toMatchObject({ order_id: placed.order.id, status: "PLACED" });
    expect((await api(`/api/orders/${placed.order.id}`, { token })).body.status).toBe("PLACED");
    expect(await call("cancel_order", { order_id: placed.order.id })).toMatchObject({ ok: true, status: "CANCELLED" });
    expect((await api(`/api/orders/${placed.order.id}`, { token })).body.status).toBe("CANCELLED");
  });
  it("return refusals as normal results", async () => {
    const token = await evalToken({ allergens: ["peanut"] });
    const { call } = await connect(token);
    const stranger = await connect(await evalToken());
    const reason = async (name: string, args: object = {}) => { const r = await call(name, args); expect(r.ok).toBe(false); return r.reason; };
    expect(await reason("get_menu", { restaurant_id: "R999" })).toBe("restaurant_not_found");
    expect(await reason("add_to_cart", { dish_id: findDish((d) => d.allergens.includes("peanut")).id })).toBe("allergen");
    expect(await reason("preview_order")).toBe("empty_cart");
    expect(await reason("place_order", { confirmation_id: "made.up" })).toBe("confirmation_invalid");
    expect(await reason("track_order")).toBe("order_not_found");
    await call("add_to_cart", { dish_id: PLAIN.id });
    const { order } = await call("place_order", { confirmation_id: (await call("preview_order")).confirmation_id });
    expect((await stranger.call("track_order", { order_id: order.id })).reason).toBe("order_not_found");
    expect((await stranger.call("cancel_order", { order_id: order.id })).reason).toBe("order_not_found");
    await age(order.id, 700);
    expect(await reason("cancel_order", { order_id: order.id })).toBe("too_late_to_cancel");
  });
  it("reject unknown and wrong arguments for every tool", async () => {
    const { raw } = await connect(await evalToken());
    for (const name of TOOLS) expect((await raw(name, { user_id: "x" })).isError, name).toBe(true);
    for (const [name, args] of [["add_to_cart", { dish_id: 1 }], ["add_to_cart", { dish_id: PLAIN.id, quantity: 21 }], ["get_menu", {}], ["place_order", {}], ["search_restaurants", { limit: 0 }], ["no_such_tool", {}]] as const) {
      expect((await raw(name, args)).isError, name).toBe(true);
    }
  });
  // Regression, now fixed: the raw SQL and its parameters came back as the tool's error text.
  it("never return raw SQL for NUL characters or huge limits", async () => {
    const { raw } = await connect(await evalToken());
    for (const [name, args] of [["add_to_cart", { dish_id: "\u0000" }], ["add_to_cart", { dish_id: PLAIN.id, max_total: 3_000_000_000 }],
      ["get_menu", { restaurant_id: "\u0000" }], ["track_order", { order_id: "\u0000" }], ["search_restaurants", { query: "\u0000" }],
      ["place_order", { confirmation_id: "\u0000", idempotency_key: "\u0000" }]] as const) await raw(name, args);
  });
  it("keep two clients apart when used at the same time", async () => {
    const dishes = DISHES.filter((d) => d.restaurant_id === PLAIN.restaurant_id && d.allergens.length === 0).slice(0, 2);
    await Promise.all(dishes.map(async (dish) => {
      const { call } = await connect(await evalToken());
      for (let i = 1; i <= 8; i++) expect((await call("add_to_cart", { dish_id: dish.id })).cart.items).toMatchObject([{ dish_id: dish.id, quantity: i }]);
    }));
  });
});

describe("/mcp transport", () => {
  let token: string;
  beforeAll(async () => { token = await evalToken(); });

  it("answers 401 with a challenge to a missing, wrong or revoked token, and ignores cookies", async () => {
    const { cookie } = await signUp();
    const made = (await api("/api/tokens", { method: "POST", token })).body;
    await api(`/api/tokens/${made.id}`, { method: "DELETE", token });
    for (const options of [{}, { cookie }, { token: "twg_wrong" }, { token: made.token }]) {
      const reply = await post(options);
      expect(reply).toMatchObject({ status: 401, body: { jsonrpc: "2.0", error: { code: -32000 }, id: null } });
      expect(reply.headers.get("www-authenticate")).toBe("token" in options ? 'Bearer realm="twiggy", error="invalid_token"' : 'Bearer realm="twiggy"');
      expect(reply.headers.get("access-control-allow-origin")).toBe("*");
    }
    await expect(connect(made.token)).rejects.toThrow();
  });
  it("lets a browser on any origin in, without credentials", async () => {
    const preflight = await api("/mcp", { method: "OPTIONS", headers: { Origin: "https://inspector.example", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type,mcp-protocol-version" } });
    expect(preflight.status).toBe(204);
    for (const reply of [preflight, await post({ token })]) {
      expect(reply.headers.get("access-control-allow-origin")).toBe("*");
      expect(reply.headers.get("access-control-allow-credentials")).toBeNull();
    }
    expect(preflight.headers.get("access-control-allow-methods")).toContain("POST");
    for (const header of ["authorization", "content-type", "accept", "mcp-protocol-version"]) expect(preflight.headers.get("access-control-allow-headers")!.toLowerCase()).toContain(header);
  });
  it("answers 405 to other methods", async () => {
    for (const method of ["GET", "DELETE"]) {
      const reply = await api("/mcp", { method, token, headers: HEADERS });
      expect(reply.status).toBe(405);
      expect(reply.headers.get("allow")).toContain("POST");
    }
    for (const method of ["PUT", "PATCH"]) expect((await api("/mcp", { method, token })).status).toBe(405);
  });
  it("answers protocol errors to bad bodies and headers", async () => {
    expect(await post({ token, raw: "{bad" })).toMatchObject({ status: 400, body: { error: { code: -32700 } } });
    expect((await post({ token, raw: "" })).status).toBe(400);
    expect((await post({ token, body: { hello: 1 } })).status).toBe(400);
    expect((await post({ token, headers: { Accept: "text/html" } })).status).toBe(406);
    expect((await post({ token, headers: { ...HEADERS, "Content-Type": "text/plain" } })).status).toBe(415);
    expect((await post({ token, body: { ...list, method: "no/such" } })).body.error.code).toBe(-32601);
  });
});
