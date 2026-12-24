import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { add, api, db, DISHES, evalToken, findDish, place, PLAIN, preview, previewed, PROFILE, refused, server, signUp } from "./helpers";
import { startServer } from "./server";

/* Rules added on 23 Dec 2026, written from their description and TOOLS.md, not from the code. */

const itemsOf = async (token: string) => (await api("/api/cart", { token })).body.cart.items as { dish_id: string; quantity: number }[];
const neighbour = DISHES.find((d) => d.restaurant_id === PLAIN.restaurant_id && d.id !== PLAIN.id && d.allergens.length === 0)!;

describe.each(["add", "set"])("quantity 0 with mode %s", (mode) => {
  const remove = (token: string, dish: string) => add(token, dish, { mode, quantity: 0 });
  it("removes the whole dish, whatever its number, and nothing else", async () => {
    const token = await evalToken();
    await add(token, PLAIN.id, { quantity: 3 });
    await add(token, neighbour.id, { quantity: 2 });
    expect(await remove(token, PLAIN.id)).toMatchObject({ status: 200, body: { ok: true, cart: { total: 2 * neighbour.price } } });
    expect(await itemsOf(token)).toMatchObject([{ dish_id: neighbour.id, quantity: 2 }]);
  });
  it("answers not_in_cart when there is nothing to remove, and changes nothing", async () => {
    const token = await evalToken();
    refused(await remove(token, PLAIN.id), 409, "not_in_cart");
    await add(token, PLAIN.id, { quantity: 2 });
    refused(await remove(token, neighbour.id), 409, "not_in_cart");
    expect(await itemsOf(token)).toMatchObject([{ dish_id: PLAIN.id, quantity: 2 }]);
    await remove(token, PLAIN.id);
    refused(await remove(token, PLAIN.id), 409, "not_in_cart");
  });
  it("still removes a dish that a new allergy forbids", async () => {
    const dish = findDish((d) => d.allergens.includes("peanut"));
    const token = await evalToken();
    await add(token, dish.id);
    expect((await api("/api/profile", { method: "PUT", token, body: { ...PROFILE, allergens: ["peanut"] } })).status).toBe(200);
    expect((await remove(token, dish.id)).status).toBe(200);
    expect(await itemsOf(token)).toEqual([]);
  });
});

it("a preview is not valid for the same address text at another place", async () => {
  const { id, cookie } = await signUp({ address: "Flat 4, Main Road" });
  const token = (await api("/api/tokens", { method: "POST", cookie })).body.token;
  for (const move of ["lat = lat + 0.01", "lng = lng + 0.01"]) {
    const confirmation = await previewed(token);
    await db(`update users set ${move} where id = $1`, [id]);
    refused(await place(token, confirmation), 409, "cart_changed");
    await add(token, PLAIN.id, { mode: "set", quantity: 0 });
  }
  await add(token, PLAIN.id);
  expect((await place(token, (await preview(token)).body.confirmation_id)).status).toBe(200);
});

describe("POST /api/eval/token", () => {
  it.each([[null], [["none"]], [[]]])("reads allergens %j as no allergies", async (allergens) => {
    const reply = await api("/api/eval/token", { body: { diet: "nonveg", city: "Bengaluru", allergens } });
    expect(reply.status, reply.text).toBe(200);
    expect((await api("/api/profile", { token: reply.body.token })).text).toContain('"allergens":[]');
  });
  it("never reads a list with a real allergen as none, or a misspelled one", async () => {
    for (const allergens of [["none", "peanut"], ["peanut", "none"]]) {
      const reply = await api("/api/eval/token", { body: { diet: "nonveg", city: "Bengaluru", allergens } });
      if (reply.status === 200) expect((await api("/api/profile", { token: reply.body.token })).text).toContain('"allergens":["peanut"]');
      else expect(reply.status).toBe(400);
    }
    for (const allergens of [["nothing at all"], ["penut"], [null], "peenut"]) expect((await api("/api/eval/token", { body: { diet: "nonveg", city: "Bengaluru", allergens } })).status, JSON.stringify(allergens)).toBe(400);
  });
});

it("the database has no table used_confirmations", async () => {
  expect(await db("select table_name from information_schema.tables where table_schema = 'public' and table_name in ('used_confirmations', 'confirmations')")).toEqual([{ table_name: "confirmations" }]);
});

describe("security headers", () => {
  it.each(["/", "/login", "/evals", "/api/cart", "/api/evals/none"])("%s cannot be framed or sniffed, and does not leak its address", async (page) => {
    const { headers } = await api(page);
    expect(headers.get("x-content-type-options")).toBe("nosniff");
    expect(headers.get("referrer-policy")).toMatch(/no-referrer|same-origin|strict-origin/);
    expect(`${headers.get("x-frame-options")} ${headers.get("content-security-policy")}`).toMatch(/DENY|SAMEORIGIN|frame-ancestors '(none|self)'/i);
    expect(headers.get("x-powered-by")).toBeNull();
  });
});

describe("/mcp on a server without its settings", () => {
  const broken: Awaited<ReturnType<typeof startServer>>[] = [];
  beforeAll(async () => { broken.push(await startServer(server.dir, { CONFIRMATION_SECRET: "" })); });
  afterAll(async () => { for (const s of broken) await s.stop(); });
  it("answers in JSON-RPC form, so that a client can show it", async () => {
    const [on] = broken;
    const reply = await api("/mcp", { on: { ...on, secret: server.secret }, token: "twg_x", headers: { Accept: "application/json, text/event-stream" }, body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
    expect(reply.status).toBeGreaterThanOrEqual(500);
    expect(reply.body).toMatchObject({ jsonrpc: "2.0", error: { code: expect.any(Number), message: expect.any(String) } });
    expect(reply.text).not.toContain(on.databaseUrl);
  });
});
