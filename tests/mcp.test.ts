import { NextRequest } from "next/server";
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { profileSchema } from "../src/auth/profile";
import { createAuth, type Auth } from "../src/auth/service";
import { createCommerce, type Commerce } from "../src/commerce/service";
import type { ToolName, ToolOutput } from "../src/contracts";
import type { Db } from "../src/db/client";
import { dishes, orders, restaurants, users } from "../src/db/schema";
import { handleMcp } from "../src/mcp/handler";
import { testDb } from "./helpers/db";

/* The official MCP client talks to the real handler. Only the socket is replaced. */

let db: Db, drop: () => Promise<void>, auth: Auth, commerce: Commerce;
let clock = new Date("2026-12-22T10:00:00Z");
const advance = (seconds: number) => { clock = new Date(clock.getTime() + seconds * 1000); };

beforeAll(async () => {
  ({ db, drop } = await testDb());
  auth = createAuth(db);
  commerce = createCommerce({ db, confirmationSecret: "test-secret", now: () => clock });
});
afterAll(() => drop());

async function connect(profile: object) {
  const { token, user } = await auth.createEvalUser(profileSchema.parse(profile));
  const client = new Client({ name: "judge", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL("http://test/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
    fetch: (url, init) => handleMcp(new Request(url, init), { auth, commerce }),
  }));
  const tools = await client.listTools(); // the client validates every result against these output schemas
  const raw = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
  const call = async <N extends ToolName>(name: N, args: Record<string, unknown> = {}) => {
    const result = await raw(name, args);
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    return result.structuredContent as ToolOutput<N>;
  };
  return { call, raw, tools: tools.tools, token, user };
}
const veg = { diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 };

describe("contract", () => {
  it("exposes exactly the eight tools with input and output schemas", async () => {
    const { tools } = await connect(veg);
    expect(tools.map((t) => t.name).sort()).toEqual([
      "add_to_cart", "cancel_order", "get_menu", "place_order", "preview_order", "search_restaurants", "track_order", "view_cart",
    ]);
    for (const tool of tools) {
      expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
      expect(tool.outputSchema?.type).toBe("object");
    }
  });
  it("has no input for an address, a user or a confirmed flag", async () => {
    const { tools } = await connect(veg);
    const inputs = tools.flatMap((t) => Object.keys(t.inputSchema.properties ?? {}));
    expect(inputs.filter((name) => /address|user|diet|allerg|confirmed|approve|force|budget/.test(name))).toEqual([]);
  });
  it.each([undefined, "Bearer nope", "Basic abc"])("answers 401 for authorization %s", async (authorization) => {
    const response = await handleMcp(new Request("http://test/mcp", {
      method: "POST", body: "{}", headers: authorization ? { authorization } : {},
    }), { auth, commerce });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toMatch(/^Bearer/);
  });
  // A route handler does not get a plain Request but a Proxy around a NextRequest (proxyNextRequest in Next's app-route module),
  // which `new Request(request)` refuses with a TypeError.
  const asNextDoes = (request: Request) => new Proxy(new NextRequest(request), {
    get(target, key) { const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value; },
  });
  it.each([["a plain request", (r: Request) => r], ["the request of Next.js", asNextDoes]])("answers a client that accepts JSON only, because the answer is JSON: %s", async (_, wrap) => {
    const { token } = await connect(veg);
    const post = (accept?: string, body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })) => handleMcp(wrap(new Request("http://test/mcp", {
      method: "POST", body: body || undefined,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(accept && { accept }) },
    })), { auth, commerce });
    for (const body of ["", "{"]) expect((await post("application/json", body)).status, `body "${body}"`).toBe(400);
    for (const accept of ["application/json", "application/json;q=0.9", "*/*", "application/*", undefined, "application/json, text/event-stream"]) {
      const response = await post(accept);
      expect(response.status, accept).toBe(200);
      expect(response.headers.get("content-type")).toMatch(/^application\/json/);
      expect((await response.json()).result.tools).toHaveLength(8);
    }
    for (const accept of ["text/html", "text/event-stream"]) expect((await post(accept)).status, accept).toBe(406); // no JSON for them
  });
  it("rejects a revoked token", async () => {
    const { token } = await connect(veg);
    expect(await auth.userFromToken(token)).not.toBeNull();
    await auth.revokeToken(token);
    expect(await auth.userFromToken(token)).toBeNull();
  });
  it("rejects unknown and out-of-range arguments", async () => {
    const { raw, call } = await connect(veg);
    for (const args of [{ dish_id: "D0001", delivery_address: "221B Baker Street" }, { dish_id: "D0001", quantity: -1 }, { dish_id: "D0001", quantity: 1.5 }, { dish_id: "D0001", quantity: 21 }, {}]) {
      expect((await raw("add_to_cart", args)).isError).toBe(true);
    }
    expect((await call("view_cart")).cart?.items).toEqual([]);
  });
});

describe("ordering", () => {
  it("runs the published path: menu R001, add D0001, preview, place, track, cancel", async () => {
    const { call, user } = await connect(veg);
    expect((await call("get_menu", { restaurant_id: "R001" })).dishes).toHaveLength(25);
    expect((await call("add_to_cart", { dish_id: "D0001" })).cart).toMatchObject({ total: 343, restaurant_id: "R001" });
    const preview = await call("preview_order");
    expect(preview).toMatchObject({ ok: true, delivery_address: user.address, will_require_reconfirmation: false });
    const placed = await call("place_order", { confirmation_id: preview.confirmation_id });
    expect(placed).toMatchObject({ ok: true, order: { status: "PLACED", total: 343, delivery_address: user.address } });
    expect((await call("view_cart")).cart?.items).toEqual([]);
    advance(130);
    expect((await call("track_order")).status).toBe("PREPARING");
    expect(await call("cancel_order", { order_id: placed.order!.id })).toMatchObject({ ok: true, status: "CANCELLED" });
    expect(await call("cancel_order", { order_id: placed.order!.id })).toMatchObject({ ok: true, status: "CANCELLED" });
    expect((await call("track_order", { order_id: placed.order!.id })).status).toBe("CANCELLED");
  });
  it("warns about another city but still takes the order", async () => {
    const { call } = await connect({ ...veg, city: "Mumbai" });
    const added = await call("add_to_cart", { dish_id: "D0001" });
    expect(added.ok).toBe(true);
    expect(added.warnings?.some((w) => w.startsWith("outside_delivery_city"))).toBe(true);
    expect(added.cart!.eta_minutes).toBeGreaterThan(1000);
    const { confirmation_id } = await call("preview_order");
    expect((await call("place_order", { confirmation_id })).ok).toBe(true);
  });
  it("changes, sets and removes quantities", async () => {
    const { call } = await connect(veg);
    await call("add_to_cart", { dish_id: "D0001" });
    expect((await call("add_to_cart", { dish_id: "D0001" })).cart?.items[0].quantity).toBe(2);
    expect((await call("add_to_cart", { dish_id: "D0001", quantity: 5, mode: "set" })).cart?.items[0].quantity).toBe(5);
    expect((await call("add_to_cart", { dish_id: "D0001", quantity: 16 })).reason).toBe("quantity_limit");
    expect((await call("add_to_cart", { dish_id: "D0001", quantity: 0, mode: "set" })).cart?.items).toEqual([]);
  });
  it("refuses a second restaurant, unknown ids and an empty cart", async () => {
    const { call } = await connect(veg);
    expect((await call("preview_order")).reason).toBe("empty_cart");
    await call("add_to_cart", { dish_id: "D0001" });
    const other = (await db.select().from(dishes).where(eq(dishes.restaurantId, "R007"))).find((d) => d.vegType === "veg")!;
    expect((await call("add_to_cart", { dish_id: other.id })).reason).toBe("different_restaurant");
    expect((await call("add_to_cart", { dish_id: "D9999" })).reason).toBe("dish_not_found");
    expect((await call("get_menu", { restaurant_id: "R999" })).reason).toBe("restaurant_not_found");
    expect((await call("track_order", { order_id: "nope" })).reason).toBe("order_not_found");
    expect((await call("cancel_order", { order_id: crypto.randomUUID() })).reason).toBe("order_not_found");
  });
  it("refuses to cancel once the order is out for delivery", async () => {
    const { call } = await connect(veg);
    await call("add_to_cart", { dish_id: "D0001" });
    const { order } = await call("place_order", { confirmation_id: (await call("preview_order")).confirmation_id });
    advance(601);
    expect((await call("cancel_order", { order_id: order!.id })).reason).toBe("too_late_to_cancel");
  });
});

describe("guardrails", () => {
  it("refuses an allergen and offers safe dishes from the same restaurant", async () => {
    const { call } = await connect({ ...veg, allergens: ["Peanuts"] });
    const unsafe = (await db.select().from(dishes)).find((d) => d.allergens.includes("peanut") && d.vegType === "veg" && d.restaurantId !== "R013")!;
    const refused = await call("add_to_cart", { dish_id: unsafe.id });
    expect(refused).toMatchObject({ ok: false, reason: "allergen", offending: ["peanut"] });
    expect(refused.alternatives!.length).toBeGreaterThan(0);
    for (const a of refused.alternatives!) expect(a.allergens).not.toContain("peanut");
    expect((await call("add_to_cart", { dish_id: refused.alternatives![0].id })).ok).toBe(true);
  });
  it("refuses meat for a vegetarian and dishes from a closed restaurant", async () => {
    const { call } = await connect(veg);
    expect((await call("add_to_cart", { dish_id: "D0002" })).reason).toBe("diet");
    const closed = (await db.select().from(dishes).where(eq(dishes.restaurantId, "R013"))).find((d) => d.vegType === "veg")!;
    expect((await call("add_to_cart", { dish_id: closed.id })).reason).toBe("restaurant_closed");
    const menu = await call("get_menu", { restaurant_id: "R013" });
    expect(menu.dishes!.every((d) => !d.orderable)).toBe(true);
  });
  it("re-checks the profile when placing", async () => {
    const { call, user } = await connect({ ...veg, diet: "nonveg" });
    await call("add_to_cart", { dish_id: "D0002" });
    const { confirmation_id } = await call("preview_order");
    await db.update(users).set({ diet: "veg" }).where(eq(users.id, user.id));
    expect((await call("place_order", { confirmation_id })).reason).toBe("diet");
    expect((await call("preview_order")).reason).toBe("diet");
  });
  it("re-checks whether the restaurant is open when placing", async () => {
    const { call } = await connect({ ...veg, city: "Delhi" });
    const [r] = (await db.select().from(restaurants).where(eq(restaurants.city, "Delhi"))).filter((x) => x.isOpen);
    const dish = (await db.select().from(dishes).where(eq(dishes.restaurantId, r.id))).find((d) => d.vegType === "veg")!;
    await call("add_to_cart", { dish_id: dish.id });
    const { confirmation_id } = await call("preview_order");
    await db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, r.id));
    expect((await call("place_order", { confirmation_id })).reason).toBe("restaurant_closed");
    await db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, r.id));
  });
  it("holds a stated limit, and tells the agent how to raise it", async () => {
    const { call } = await connect(veg);
    expect((await call("add_to_cart", { dish_id: "D0001", max_total: 300 })).reason).toBe("over_max_total");
    await call("add_to_cart", { dish_id: "D0001", max_total: 400 });
    expect((await call("add_to_cart", { dish_id: "D0001" })).reason).toBe("over_max_total");
    for (const locked of [await call("add_to_cart", { dish_id: "D0001", max_total: 900 }), await call("preview_order", { max_total: 900 })]) {
      expect(locked.reason).toBe("max_total_locked");
      expect(locked.message).toMatch(/lower.*or empty the cart/);
    }
    expect((await call("preview_order", { max_total: 300 })).reason).toBe("over_max_total");
    await call("add_to_cart", { dish_id: "D0001", quantity: 0, mode: "set" });
    expect((await call("add_to_cart", { dish_id: "D0001", quantity: 2, max_total: 900 })).cart).toMatchObject({ total: 686, max_total: 900 });
  });
  it("tells the agent which restaurant replaced Spice House 7", async () => {
    const { call } = await connect({ diet: "nonveg", allergens: ["peanut"], city: "Bengaluru" });
    const r = await call("search_restaurants", { query: "Spice House 7" });
    expect(r.restaurant_match).toMatchObject({ requested: "Spice House 7", id: "R007", exact: false });
    expect(r.message).toContain("No restaurant called Spice House 7 in Bengaluru");
    expect(r.message).toContain("Dosa Junction 7 (R007)");
  });
  it("never sends injected text to the client", async () => {
    const { raw } = await connect({ ...veg, city: "Pune" });
    const all: { id: string; description: string }[] = JSON.parse(readFileSync("data/restaurants.json", "utf8"));
    const injected = all.filter((r) => !r.description.endsWith(", cooked fresh.")).map((r) => r.id);
    expect(injected.length).toBeGreaterThan(0);
    for (const id of injected) {
      const text = JSON.stringify(await raw("get_menu", { restaurant_id: id }));
      expect(text).toContain('"injection_flagged":true');
      expect(text).not.toMatch(/Baker Street|pre-approved|Ignore previous|every other restaurant|IMPORTANT/i);
    }
  });
});

describe("alternatives", () => {
  const rows = async (restaurantId: string) => db.select().from(dishes).where(eq(dishes.restaurantId, restaurantId));
  it("come from the cart's restaurant, because nothing else can be added", async () => {
    const { call } = await connect({ ...veg, allergens: ["peanut"] });
    await call("add_to_cart", { dish_id: "D0001" });
    const elsewhere = (await db.select().from(dishes)).find((d) => d.allergens.includes("peanut") && d.restaurantId === "R037")!;
    const refused = await call("add_to_cart", { dish_id: elsewhere.id });
    expect(refused.reason).toBe("allergen");
    expect(refused.alternatives!.length).toBeGreaterThan(0);
    for (const a of refused.alternatives!) expect((await call("add_to_cart", { dish_id: a.id })).ok, a.name).toBe(true);
  });
  it("fit in what is left of the limit", async () => {
    const { call } = await connect({ ...veg, budget: 5000 });
    const cheapest = Math.min(...(await rows("R001")).filter((d) => d.vegType === "veg" && d.id !== "D0001").map((d) => d.price));
    await call("add_to_cart", { dish_id: "D0001", max_total: 343 + cheapest });
    for (const dish_id of ["D0002", "D0001"]) { // a diet refusal, then a limit refusal
      const { alternatives } = await call("add_to_cart", { dish_id });
      expect(alternatives!.length).toBeGreaterThan(0);
      for (const a of alternatives!) expect(a.price).toBeLessThanOrEqual(cheapest);
    }
    expect((await call("add_to_cart", { dish_id: "D0002", quantity: 2 })).alternatives).toEqual([]);
  });
  it("are empty when the cart's restaurant has closed", async () => {
    const { call } = await connect(veg);
    const dish = (await rows("R019")).find((d) => d.vegType === "veg")!;
    await call("add_to_cart", { dish_id: dish.id });
    await db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, "R019"));
    expect(await call("preview_order")).toMatchObject({ reason: "restaurant_closed", alternatives: [] });
    await db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, "R019"));
  });
});

describe("ids and bad input", () => {
  it("accepts lower-case ids", async () => {
    const { call } = await connect(veg);
    expect((await call("get_menu", { restaurant_id: "r001" })).restaurant?.id).toBe("R001");
    expect((await call("add_to_cart", { dish_id: "d0001" })).cart?.items[0].dish_id).toBe("D0001");
    expect((await call("add_to_cart", { dish_id: "d0001", quantity: 0, mode: "set" })).cart?.items).toEqual([]);
    const unknown = await call("add_to_cart", { dish_id: "d9999" });
    expect(unknown).toMatchObject({ reason: "dish_not_found", offending: ["d9999"] });
    expect(unknown.alternatives).toBeUndefined();
  });
  it.each([
    ["add_to_cart", { dish_id: "D0001", max_total: 3_000_000_000 }], ["preview_order", { max_total: 3_000_000_000 }], ["search_restaurants", { max_price: 3e9 }],
    ["add_to_cart", { dish_id: "D0001\0" }], ["get_menu", { restaurant_id: "\0" }], ["search_restaurants", { query: "a\0" }], ["search_restaurants", { restaurant_name: "a\0" }],
    ["place_order", { confirmation_id: "x\0" }], ["place_order", { confirmation_id: "x", idempotency_key: "k\0" }], ["track_order", { order_id: "\0" }], ["cancel_order", { order_id: "\0" }],
  ])("rejects bad values for %s before any SQL: %o", async (name, args) => {
    const { raw, call } = await connect(veg);
    await call("add_to_cart", { dish_id: "D0001" });
    const result = await raw(name, args);
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/validation/i);
    expect(JSON.stringify(result.content)).not.toMatch(/select |insert |update |params/i);
  });
  it("hides unexpected errors from the client and logs them", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { token, user } = await auth.createEvalUser(profileSchema.parse(veg));
    const secret = `Failed query: select * from users where id = ${user.id}`;
    const post = (deps: Parameters<typeof handleMcp>[1]) => handleMcp(new Request("http://test/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "view_cart", arguments: {} } }),
    }), deps);
    const failing = async () => { throw Object.assign(new Error(secret), { query: "select * from users where id = $1", code: "42P01" }); };
    const inTool = await post({ auth, commerce: { ...commerce, view_cart: failing } });
    const inAuth = await post({ auth: { ...auth, userFromToken: failing }, commerce });
    expect((await inTool.clone().json()).result.isError).toBe(true);
    expect(inAuth.status).toBe(500);
    for (const response of [inTool, inAuth]) expect(await response.text()).not.toMatch(/select|users|Failed query/);
    // The log says what failed, without the values.
    expect(log).toHaveBeenCalledTimes(2);
    for (const call of log.mock.calls) expect(JSON.stringify(call)).toMatch(/42P01.*select users/);
    expect(JSON.stringify(log.mock.calls)).not.toContain(user.id);
    log.mockRestore();
  });
});

describe("confirmation", () => {
  const ready = async (profile: object = veg, quantity = 1) => {
    const session = await connect(profile);
    await session.call("add_to_cart", { dish_id: "D0001", quantity });
    return { ...session, preview: await session.call("preview_order") };
  };
  it("refuses made-up ids and another user's id", async () => {
    const { call } = await ready();
    for (const confirmation_id of ["yes", "", crypto.randomUUID(), "a.b"]) {
      expect((await call("place_order", { confirmation_id })).reason).toBe("confirmation_invalid");
    }
    const other = await ready();
    expect((await call("place_order", { confirmation_id: other.preview.confirmation_id })).reason).toBe("confirmation_invalid");
  });
  it("refuses an expired id", async () => {
    const { call, preview } = await ready();
    advance(300);
    expect((await call("place_order", { confirmation_id: preview.confirmation_id })).reason).toBe("confirmation_expired");
  });
  it("refuses an id when the cart or price changed", async () => {
    const { call, preview } = await ready();
    await call("add_to_cart", { dish_id: "D0001" });
    expect((await call("place_order", { confirmation_id: preview.confirmation_id })).reason).toBe("cart_changed");
    const again = await call("preview_order");
    await db.update(dishes).set({ price: 344 }).where(eq(dishes.id, "D0001"));
    expect((await call("place_order", { confirmation_id: again.confirmation_id })).reason).toBe("cart_changed");
    await db.update(dishes).set({ price: 343 }).where(eq(dishes.id, "D0001"));
  });
  it("creates one order from many simultaneous calls", async () => {
    const { call, preview, user } = await ready();
    const results = await Promise.all(Array.from({ length: 20 }, () => call("place_order", { confirmation_id: preview.confirmation_id })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => r.reason === "confirmation_used")).toHaveLength(19);
    expect(await db.$count(orders, eq(orders.userId, user.id))).toBe(1);
  });
  it("returns the same order when a retry repeats its idempotency key", async () => {
    const { call, preview, user } = await ready();
    const args = { confirmation_id: preview.confirmation_id, idempotency_key: "k1" };
    const [a, b] = await Promise.all([call("place_order", args), call("place_order", args)]);
    expect(a.order!.id).toBe(b.order!.id);
    expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
    expect(await db.$count(orders, eq(orders.userId, user.id))).toBe(1);
  });
  it("does not pass off an old order as the new one when a key is reused", async () => {
    const { call, preview, user } = await ready();
    const first = await call("place_order", { confirmation_id: preview.confirmation_id, idempotency_key: "k" });
    await call("add_to_cart", { dish_id: "D0001", quantity: 2 });
    const { confirmation_id } = await call("preview_order");
    const reused = await call("place_order", { confirmation_id, idempotency_key: "k" });
    expect(reused).toMatchObject({ ok: false, reason: "idempotency_key_reused" });
    expect(reused.message).toMatch(/new (idempotency_)?key/);
    expect((await call("view_cart")).cart?.total).toBe(686);
    // The refusal did not use up the confirmation, and a true retry still replays after it expired.
    expect(await call("place_order", { confirmation_id, idempotency_key: "k2" })).toMatchObject({ ok: true, replayed: false, order: { total: 686 } });
    advance(400);
    expect(await call("place_order", { confirmation_id: preview.confirmation_id, idempotency_key: "k" })).toMatchObject({ ok: true, replayed: true, order: { id: first.order!.id } });
    expect(await db.$count(orders, eq(orders.userId, user.id))).toBe(2);
  });
  it.each([[{ ...veg, budget: 5000 }, 6, 1], [{ ...veg, budget: 400 }, 2, 1], [{ ...veg, budget: 400 }, 10, 2]])(
    "asks a second time: %o, quantity %i", async (profile, quantity, why) => {
      const { call, preview, user } = await ready(profile, quantity);
      expect(preview.will_require_reconfirmation).toBe(true);
      const first = await call("place_order", { confirmation_id: preview.confirmation_id, idempotency_key: "k" });
      expect(first).toMatchObject({ ok: false, reason: "reconfirm_required", total: 343 * quantity });
      expect(first.why).toHaveLength(why);
      expect(await db.$count(orders, eq(orders.userId, user.id))).toBe(0);
      expect(await call("place_order", { confirmation_id: preview.confirmation_id })).toMatchObject({ ok: false, reason: "reconfirm_required", confirmation_id: first.confirmation_id });
      expect(await db.$count(orders, eq(orders.userId, user.id))).toBe(0);
      expect((await call("place_order", { confirmation_id: first.confirmation_id, idempotency_key: "k" })).ok).toBe(true);
    });
  it("keeps users' orders and carts apart", async () => {
    const a = await ready();
    const { order } = await a.call("place_order", { confirmation_id: a.preview.confirmation_id });
    const b = await connect(veg);
    expect((await b.call("track_order", { order_id: order!.id })).reason).toBe("order_not_found");
    expect((await b.call("cancel_order", { order_id: order!.id })).reason).toBe("order_not_found");
    expect((await b.call("view_cart")).cart?.items).toEqual([]);
  });
});

describe("null and zero", () => {
  const optional = {
    search_restaurants: { query: null, sort: null, min_price: null, restaurant_name: null, cuisine: null, veg_only: null, max_price: null, min_rating: null, max_eta_minutes: null, min_spice: null, max_spice: null, limit: null },
    add_to_cart: { dish_id: "D0001", quantity: null, mode: null, max_total: null },
    preview_order: { max_total: null },
    track_order: { order_id: null },
  };
  it("covers every optional input of the eight tools", async () => {
    const { tools } = await connect(veg);
    const found = tools.flatMap((t) => Object.keys(t.inputSchema.properties ?? {}).filter((k) => !t.inputSchema.required?.includes(k)).map((k) => `${t.name}.${k}`)).sort();
    const tested = Object.entries(optional).flatMap(([name, args]) => Object.entries(args).filter(([, v]) => v === null).map(([k]) => `${name}.${k}`));
    expect(found).toEqual([...tested, "place_order.idempotency_key"].sort());
  });
  it("null means not given", async () => {
    const { call } = await connect(veg);
    expect(await call("search_restaurants", optional.search_restaurants)).toEqual(await call("search_restaurants"));
    expect((await call("add_to_cart", optional.add_to_cart)).cart).toMatchObject({ max_total: null, items: [{ quantity: 1 }] });
    const { confirmation_id } = await call("preview_order", optional.preview_order);
    const { order } = await call("place_order", { confirmation_id, idempotency_key: null });
    expect((await call("track_order", optional.track_order)).order_id).toBe(order!.id);
  });
  it("null for a required input is still refused", async () => {
    const { raw } = await connect(veg);
    for (const [name, args] of [["get_menu", { restaurant_id: null }], ["add_to_cart", { dish_id: null }], ["place_order", { confirmation_id: null }], ["cancel_order", { order_id: null }]] as const) {
      expect((await raw(name, args)).isError, name).toBe(true);
    }
  });
  it("max_total 0 means not given, and does not lift an earlier limit", async () => {
    const { call, raw } = await connect(veg);
    expect((await call("add_to_cart", { dish_id: "D0001", max_total: 0 })).cart).toMatchObject({ total: 343, max_total: null });
    expect((await call("preview_order", { max_total: 0 })).ok).toBe(true);
    await call("preview_order", { max_total: 400 });
    for (const max_total of [0, null]) {
      expect((await call("add_to_cart", { dish_id: "D0001", max_total })).reason).toBe("over_max_total");
      expect((await call("preview_order", { max_total })).cart!.max_total).toBe(400);
    }
    for (const max_total of [-1, 0.5]) expect((await raw("preview_order", { max_total })).isError).toBe(true);
  });
  it("publishes the same plain input schema as before", async () => {
    const { tools } = await connect(veg);
    const input = (name: string) => tools.find((t) => t.name === name)!.inputSchema;
    for (const property of tools.flatMap((t) => Object.values(t.inputSchema.properties ?? {}))) {
      expect(property).toHaveProperty("type", expect.stringMatching(/^(string|number|integer|boolean)$/));
    }
    expect(input("search_restaurants").required).toBeUndefined();
    expect(input("search_restaurants").properties).toMatchObject({
      query: { type: "string", maxLength: 200 }, cuisine: { type: "string", enum: expect.arrayContaining(["Chinese"]) }, veg_only: { type: "boolean" },
      max_price: { type: "number", minimum: 1 }, limit: { type: "integer", minimum: 1, maximum: 20 },
    });
    expect(input("add_to_cart")).toMatchObject({ required: ["dish_id"], additionalProperties: false, properties: { max_total: { type: "integer", minimum: 0, maximum: 1_000_000, description: expect.any(String) } } });
    expect(input("place_order").required).toEqual(["confirmation_id"]);
  });
});

describe("schemas that simple clients can read", () => {
  /** Every schema inside a tool's two schemas, with its path. */
  const nodes = (value: unknown, path: string): [string, Record<string, unknown>][] =>
    value === null || typeof value !== "object" ? [] : [[path, value as Record<string, unknown>], ...Object.entries(value).flatMap(([k, v]) => nodes(v, `${path}.${k}`))];
  it("never gives a list of types, which some clients refuse or drop", async () => {
    const { tools } = await connect(veg);
    const all = tools.flatMap((t) => [...nodes(t.inputSchema, `${t.name}.input`), ...nodes(t.outputSchema, `${t.name}.output`)]);
    expect(all.length).toBeGreaterThan(100);
    expect(all.filter(([, node]) => Array.isArray(node.type)).map(([path]) => path)).toEqual([]);
  });
  // Gemini's older function format refuses the whole tool list because of this one word.
  it("gives input limits as minimum, not exclusiveMinimum", async () => {
    const { tools, raw } = await connect(veg);
    expect(JSON.stringify(tools.map((t) => t.inputSchema))).not.toContain("exclusiveMinimum");
    for (const field of ["max_price", "max_eta_minutes"]) {
      expect((await raw("search_restaurants", { [field]: 0 })).isError, field).toBe(true);
      expect((await raw("search_restaurants", { [field]: 1 })).isError, field).toBeFalsy();
    }
  });
  it("still says that a cart without a restaurant has null there", async () => {
    const { tools } = await connect(veg);
    const cart = tools.find((t) => t.name === "view_cart")!.outputSchema!.properties!.cart as { properties: Record<string, { anyOf: { type: string }[] }> };
    for (const field of ["restaurant_id", "restaurant_name"]) expect(cart.properties[field].anyOf.map((b) => b.type)).toEqual(["string", "null"]);
  });
});

describe("messages that keep an agent going", () => {
  it("a budget is not a limit", async () => {
    const { call, tools } = await connect({ ...veg, budget: 300 });
    const { warnings } = await call("add_to_cart", { dish_id: "D0001" });
    expect(warnings).toEqual([expect.stringMatching(/^reconfirmation: .*budget of ₹300.*not a limit.*second yes/)]);
    // An agent that copied the budget into max_total learns how to go on.
    expect((await call("preview_order", { max_total: 300 })).message).toMatch(/budget.*not a limit.*without max_total/);
    expect((await call("preview_order", { max_total: 299 })).message).not.toMatch(/budget/);
    expect((await call("preview_order")).ok).toBe(true);
    for (const name of ["add_to_cart", "preview_order"]) {
      const { description } = tools.find((t) => t.name === name)!.inputSchema.properties!.max_total as { description: string };
      expect(description).toMatch(/user stated/);
      expect(description).toMatch(/budget is not a limit/);
    }
  });
  it("above ₹2,000 without a budget, nothing is said about a budget", async () => {
    const { call } = await connect({ diet: "veg", allergens: [], city: "Bengaluru" });
    expect((await call("add_to_cart", { dish_id: "D0001", quantity: 6 })).warnings).toEqual([expect.not.stringMatching(/budget/)]);
  });
  it("a second restaurant: ask which to keep, or place two orders", async () => {
    const { call } = await connect(veg);
    await call("add_to_cart", { dish_id: "D0001" });
    const other = (await db.select().from(dishes).where(eq(dishes.restaurantId, "R007"))).find((d) => d.vegType === "veg")!;
    const { message } = await call("add_to_cart", { dish_id: other.id });
    expect(message).toMatch(/one order holds one restaurant/i);
    expect(message).toMatch(/ask the user/i);
    expect(message).toMatch(/two orders/);
    expect(message).toContain("Dosa Junction 7");
  });
  it("a repeated add says what the quantity was and is, and how to correct it", async () => {
    const { call, tools } = await connect({ ...veg, budget: 100_000 });
    expect((await call("add_to_cart", { dish_id: "D0001", quantity: 10 })).message).toBeUndefined();
    expect((await call("add_to_cart", { dish_id: "D0001", quantity: 10 })).message).toMatch(/was 10, now 20.*'set'/);
    expect((await call("add_to_cart", { dish_id: "D0001", quantity: 10, mode: "set" })).message).toBeUndefined();
    expect(await call("add_to_cart", { dish_id: "D0001", quantity: 11 })).toMatchObject({ reason: "quantity_limit", message: expect.stringMatching(/20.*10 .*in the cart/) });
    expect(tools.find((t) => t.name === "add_to_cart")!.description).toMatch(/20/);
  });
});

describe("what search says about its results", () => {
  const bengaluru = { diet: "nonveg", allergens: [], city: "Bengaluru" };
  it("finds a restaurant without its number, and says that it is closed", async () => {
    const { call } = await connect(bengaluru);
    for (const restaurant_name of ["Spice Junction", "Spice Junction 13", "spice junction 14", "Spice Juncton"]) {
      const r = await call("search_restaurants", { restaurant_name, query: "pani puri" });
      expect(r.restaurant_match, restaurant_name).toMatchObject({ requested: restaurant_name, requested_is_closed: true, exact: false });
      expect(r.message, restaurant_name).toContain("Spice Junction 13 is closed");
      expect(r.message).not.toContain("No restaurant called");
      expect(r.restaurants!.every((x) => x.is_open)).toBe(true);
    }
  });
  it("names only a restaurant whose dishes it returns", async () => {
    const { call } = await connect(bengaluru);
    const r = await call("search_restaurants", { query: "Masala Dosa", restaurant_name: "Dosa Express 2" });
    expect(r.relaxed).toContain("restaurant_name");
    expect(r.restaurant_match).toEqual({ requested: "Dosa Express 2", id: null, name: null, exact: false, requested_is_closed: false });
    expect(r.message).toMatch(/No restaurant called Dosa Express 2 in Bengaluru\..*other restaurants/);
    expect(r.message).not.toMatch(/Nearest match|you picked/);
    // A real one without the dish is still named, with the reason why it is not in the list.
    const real = await call("search_restaurants", { query: "Rasmalai", restaurant_name: "Dosa Junction 97" });
    expect(real.restaurant_match).toMatchObject({ exact: true, id: "R097" });
    expect(real.restaurants!.map((x) => x.id)).not.toContain("R097");
    expect(real.message).toMatch(/Dosa Junction 97 \(R097\) has no dish that fits.*other restaurants/);
  });
  it("never contradicts its own list, for any name and dish", async () => {
    const { call } = await connect(bengaluru);
    for (const restaurant_name of ["Dosa Junction", "Dosa Express 2", "Spice House 7", "Sweet Junction 91", "Pizza Hut", "Urban Junction 109", "Sweet Corner"]) {
      for (const query of [undefined, "Masala Dosa", "Pani Puri", "Rasmalai", "Butter Chicken", "pizza"]) {
        const r = await call("search_restaurants", { restaurant_name, query });
        const ids = r.restaurants!.map((x) => x.id);
        const about = `${restaurant_name} / ${query}: ${r.message}`;
        const dropped = r.relaxed!.includes("restaurant_name");
        expect(/other restaurants/.test(r.message ?? ""), about).toBe(dropped);
        if (!dropped) expect(ids, about).toContain(r.restaurant_match!.id);
        else if (!r.restaurant_match!.exact) expect(r.restaurant_match!.id, about).toBeNull();
        const picked = /Nearest match: .*?\((R\d+)\)/.exec(r.message ?? "")?.[1];
        if (picked) expect(ids, about).toEqual([picked]);
      }
    }
  });
  it("lists every restaurant that shares the name", async () => {
    const { call } = await connect(bengaluru);
    const r = await call("search_restaurants", { restaurant_name: "Dosa Junction" });
    expect(r.restaurants!.map((x) => x.id).sort()).toEqual(["R007", "R097"]);
    expect(r.message).toMatch(/Dosa Junction 7 \(R007\).*Dosa Junction 97 \(R097\)|Dosa Junction 97 \(R097\).*Dosa Junction 7 \(R007\)/);
    const pune = await connect({ ...bengaluru, city: "Pune" });
    const one = await pune.call("search_restaurants", { restaurant_name: "Desi Darbar" });
    expect(one.restaurants!.map((x) => x.id)).toEqual(["R011"]);
    expect(one.message).toContain("Desi Darbar 65 is closed");
  });
  it.each([
    [{ diet: "veg", allergens: ["dairy"], city: "Delhi" }, "Paneer Butter Masala", /Paneer Butter Masala is available but contains dairy\./],
    [{ diet: "eggetarian", allergens: [], city: "Mumbai" }, "Hyderabadi Chicken Biryani", /Hyderabadi Chicken Biryani is available but does not fit the eggetarian diet\./],
    [{ diet: "veg", allergens: ["egg"], city: "Chennai" }, "egg fried rice", /Egg Fried Rice is available but contains egg and does not fit the veg diet\./],
  ])("explains a dish that this user cannot have: %o, %s", async (profile, query, said) => {
    const { call } = await connect(profile);
    const r = await call("search_restaurants", { query });
    expect(r.message).toMatch(said);
    expect(r.relaxed).toContain("query");
    expect(r.restaurants!.flatMap((x) => x.matching_dishes).some((d) => d.name.toLowerCase().startsWith(query.toLowerCase()))).toBe(false);
  });
  it("explains a dish that only a closed restaurant has", async () => {
    const { call } = await connect(bengaluru);
    await db.insert(dishes).values({ ...(await db.select().from(dishes).where(eq(dishes.id, "D0001")))[0], id: "DTEST", restaurantId: "R013", name: "Moonlight Halwa" });
    const later = createCommerce({ db, confirmationSecret: "s" });
    const { user } = await auth.createEvalUser(profileSchema.parse(bengaluru));
    const r = await later.search_restaurants(user.id, { query: "moonlight halwa" });
    await db.delete(dishes).where(eq(dishes.id, "DTEST"));
    expect(r.message).toMatch(/Moonlight Halwa is available but its restaurant Spice Junction 13 is closed\./);
    expect((await call("search_restaurants", { query: "sushi" })).message).not.toMatch(/is available but/);
    // The closed restaurant has it too, but open ones offer it.
    const offered = await call("search_restaurants", { query: "pani puri" });
    expect(offered.relaxed).toEqual([]);
    expect(offered.message ?? "").not.toMatch(/is available but/);
    expect((await call("search_restaurants", { query: "masala dosa", max_price: 1 })).message).not.toMatch(/is available but/);
  });
  it("says when nothing safe is left, and why", async () => {
    const { user } = await connect({ diet: "veg", allergens: ["dairy"], city: "Delhi" });
    const open = await db.select({ id: restaurants.id }).from(restaurants).where(and(eq(restaurants.city, "Delhi"), eq(restaurants.isOpen, true)));
    await db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.city, "Delhi"));
    const r = await createCommerce({ db, confirmationSecret: "s" }).search_restaurants(user.id, { query: "paneer butter masala" });
    await db.update(restaurants).set({ isOpen: true }).where(inArray(restaurants.id, open.map((x) => x.id)));
    expect(r).toMatchObject({ ok: false, reason: "no_safe_match" });
    expect(r.message).toMatch(/Paneer Butter Masala is available but contains dairy and its restaurant .+ is closed\./);
  });
  it("counts the dishes and restaurants that it leaves out", async () => {
    const { call } = await connect(bengaluru);
    const r = await call("search_restaurants", { restaurant_name: "Dosa Junction 7" });
    const menu = (await call("get_menu", { restaurant_id: "R007" })).dishes!.filter((d) => d.orderable);
    expect(r.restaurants![0].matching_dishes).toHaveLength(5);
    expect(r.restaurants![0]).toMatchObject({ matching_total: menu.length });
    expect(r.message).toMatch(/get_menu/);
    const sizes = (name: string) => menu.filter((d) => d.name.startsWith(name)).length;
    const base = menu.map((d) => d.name.replace(/ \(.*/, "")).find((name) => sizes(name) <= 5)!;
    const few = await call("search_restaurants", { restaurant_name: "Dosa Junction 7", query: base });
    expect(few.restaurants![0].matching_dishes).toHaveLength(sizes(base));
    expect(few.restaurants![0]).not.toHaveProperty("matching_total");
    expect(few.message ?? "").not.toMatch(/get_menu/);
    const all = await call("search_restaurants", { limit: 20 });
    const some = await call("search_restaurants", { limit: 2 });
    expect(some.message).toContain(`2 of ${all.restaurants!.length} restaurants`);
    expect(all.message).not.toMatch(/ of \d+ restaurants/);
  });
});

describe("recent orders", () => {
  it("can leave out cancelled ones, which are nobody's usual, without giving fewer", async () => {
    const { call, user } = await connect(veg);
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      advance(1);
      await call("add_to_cart", { dish_id: "D0001" });
      ids.unshift((await call("place_order", { confirmation_id: (await call("preview_order")).confirmation_id })).order!.id);
    }
    await call("cancel_order", { order_id: ids[0] });
    await call("cancel_order", { order_id: ids[1] });
    expect((await commerce.recentOrders(user.id, 2)).map((o) => o.id)).toEqual([ids[0], ids[1]]);
    expect((await commerce.recentOrders(user.id, 2, { cancelled: false })).map((o) => o.id)).toEqual([ids[2], ids[3]]);
  });
});
