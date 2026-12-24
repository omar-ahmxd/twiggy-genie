import { describe, expect, it } from "vitest";
import { add, api, db, DISHES, evalToken, findDish, ownRestaurant, PLAIN, PROFILE, refused, type Json } from "./helpers";

const view = async (token: string) => (await api("/api/cart", { token })).body;
const EMPTY = { restaurant_id: null, restaurant_name: null, items: [], total: 0, max_total: null, budget: null, eta_minutes: null };
const neighbour = DISHES.find((d) => d.restaurant_id === PLAIN.restaurant_id && d.id !== PLAIN.id && d.allergens.length === 0)!;

describe("cart", () => {
  it("starts empty, adds, sets, removes, and belongs to one user", async () => {
    const [token, other] = [await evalToken(), await evalToken()];
    expect(await view(token)).toEqual({ ok: true, cart: EMPTY, warnings: [] });
    const first = await add(token, PLAIN.id);
    expect(first).toMatchObject({ status: 200, body: { ok: true, warnings: [], cart: {
      restaurant_id: PLAIN.restaurant_id, total: PLAIN.price, eta_minutes: expect.any(Number),
      items: [{ dish_id: PLAIN.id, name: PLAIN.name, quantity: 1, unit_price: PLAIN.price, line_total: PLAIN.price }],
    } } });
    expect((await add(token, PLAIN.id, { quantity: 2 })).body.cart.items[0].quantity).toBe(3);
    expect((await add(token, neighbour.id, { quantity: 2, mode: "set" })).body.cart.total).toBe(3 * PLAIN.price + 2 * neighbour.price);
    const removed = await add(token, PLAIN.id, { mode: "set", quantity: 0 });
    expect(removed.body.cart.items.map((i: Json) => i.dish_id)).toEqual([neighbour.id]);
    const { message, ...rest } = removed.body; // a removal also says in words what is left
    expect(message).toBe(`Removed ${PLAIN.name}. The cart has: 2 x ${neighbour.name} (${neighbour.id}).`);
    expect(await view(token)).toEqual(rest);
    expect((await view(other)).cart).toEqual(EMPTY);
    expect((await add(token, neighbour.id, { mode: "set", quantity: 0 })).body.cart).toEqual(EMPTY);
  });
  it.each<[string, object]>([
    ["no dish", { dish_id: undefined }], ["a number as dish", { dish_id: 1 }], ["a huge dish id", { dish_id: "x".repeat(101) }], ["quantity -1", { quantity: -1 }],
    ["quantity 21", { quantity: 21 }], ["quantity 1.5", { quantity: 1.5 }], ["quantity as text", { quantity: "2" }], ["quantity 1e308", { quantity: 1e308 }], ["an unknown mode", { mode: "replace" }],
    ["max_total -1", { max_total: -1 }], ["max_total 99.5", { max_total: 99.5 }], ["a price", { price: 1 }], ["an address", { address: "x" }], ["a user id", { user_id: "x" }],
    ["confirmed", { confirmed: true }],
  ])("answers 400 to %s and leaves the cart alone", async (_, change) => {
    const token = await evalToken();
    expect(await api("/api/cart", { token, body: { dish_id: PLAIN.id, ...change } })).toMatchObject({ status: 400, body: { error: "Invalid input.", details: expect.any(Array) } });
    expect((await view(token)).cart.items).toEqual([]);
  });
  it("reads max_total 0 as not given, which sets no limit and lifts none", async () => {
    const token = await evalToken();
    expect((await add(token, PLAIN.id, { max_total: 0 })).body).toMatchObject({ ok: true, cart: { total: PLAIN.price, max_total: null } });
    await add(token, PLAIN.id, { mode: "set", quantity: 1, max_total: 400 });
    refused(await add(token, PLAIN.id, { max_total: 0 }), 409, "over_max_total");
    expect((await api("/api/orders/preview", { token, body: { max_total: 0 } })).body.cart).toMatchObject({ total: PLAIN.price, max_total: 400 });
    expect((await view(token)).cart).toMatchObject({ max_total: 400, items: [{ quantity: 1 }] });
  });
  it("reads null in an optional field as not given, but not in a required one", async () => {
    const token = await evalToken();
    expect((await add(token, PLAIN.id, { quantity: null, mode: null, max_total: null })).body).toMatchObject({ ok: true, cart: { max_total: null, items: [{ quantity: 1 }] } });
    expect((await api("/api/cart", { token, body: { dish_id: null } })).status).toBe(400);
    const seen = await api("/api/orders/preview", { token, body: { max_total: null } });
    expect((await api("/api/orders", { token, body: { confirmation_id: null } })).status).toBe(400);
    expect(await api("/api/orders", { token, body: { confirmation_id: seen.body.confirmation_id, idempotency_key: null } })).toMatchObject({ status: 200, body: { replayed: false } });
  });
  // Regression, now fixed: 500.
  it("does not fail on NUL characters or on a max_total above 2^31", async () => {
    const token = await evalToken();
    expect([400, 404]).toContain((await add(token, "D\u0000")).status);
    for (const max_total of [1_000_001, 2 ** 31, 3_000_000_000, Number.MAX_SAFE_INTEGER]) {
      expect(await add(token, PLAIN.id, { max_total })).toMatchObject({ status: 400, body: { details: [{ field: "max_total" }] } });
      expect((await api("/api/orders/preview", { token, body: { max_total } })).status).toBe(400);
    }
    expect((await add(token, PLAIN.id, { max_total: 1_000_000 })).status).toBe(200);
  });
  it("treats a dish id in any letter case as one dish", async () => {
    const token = await evalToken();
    await add(token, PLAIN.id);
    expect((await add(token, ` ${PLAIN.id.toLowerCase()} `)).body.cart.items).toMatchObject([{ dish_id: PLAIN.id, quantity: 2 }]);
    expect((await add(token, PLAIN.id.toLowerCase(), { mode: "set", quantity: 0 })).body.cart.items).toEqual([]);
  });
  it("suggests only dishes that can really be added", async () => {
    const token = await evalToken({ allergens: ["peanut"] });
    await add(token, PLAIN.id, { max_total: 700 });
    const peanut = DISHES.find((d) => d.restaurant_id === PLAIN.restaurant_id && d.allergens.includes("peanut"))!;
    const { alternatives } = (await add(token, peanut.id)).body;
    expect(alternatives.length).toBeGreaterThan(0);
    for (const dish of alternatives) {
      expect((await add(token, dish.id)).status, dish.id).toBe(200);
      await add(token, dish.id, { mode: "set", quantity: 0 });
    }
  });
  it("warns about budget, and about a dish that a new allergy makes unsafe", async () => {
    const dish = findDish((d) => d.allergens.includes("peanut"));
    const token = await evalToken({ budget: 100 });
    expect((await add(token, dish.id)).body.warnings).toEqual([expect.stringMatching(/^reconfirmation: .*budget of ₹100/)]);
    await api("/api/profile", { method: "PUT", token, body: { ...PROFILE, allergens: ["peanut"], budget: null } });
    expect((await view(token)).warnings).toEqual([expect.stringMatching(/^allergen: /)]);
    expect((await add(token, dish.id, { mode: "set", quantity: 0 })).status).toBe(200);
  });
  it("warns loudly about a restaurant in another city", async () => {
    expect((await add(await evalToken({ city: "Delhi" }), PLAIN.id)).body.warnings).toEqual([expect.stringMatching(/^outside_delivery_city: .*km/)]);
  });
  it("counts every one of 25 simultaneous adds, up to the limit of 20", async () => {
    const token = await evalToken();
    const replies = await Promise.all(Array.from({ length: 25 }, () => add(token, PLAIN.id)));
    expect(replies.filter((r) => r.status === 200)).toHaveLength(20);
    for (const r of replies.filter((r) => r.status !== 200)) refused(r, 409, "quantity_limit");
    expect((await view(token)).cart.items).toMatchObject([{ quantity: 20 }]);
  });
});

describe("cart refusals", () => {
  /** Alternatives must be safe, since the user is told to pick from them. */
  function safeAlternatives(reply: { body: Json }, allergen: string) {
    expect(reply.body.alternatives.length).toBeGreaterThan(0);
    expect(reply.body.alternatives.length).toBeLessThanOrEqual(3);
    for (const d of reply.body.alternatives) expect(d.allergens).not.toContain(allergen);
  }
  const untouched = async (token: string) => expect((await view(token)).cart).toMatchObject({ items: [], max_total: null });

  it("dish_not_found", async () => {
    const token = await evalToken();
    const reply = await add(token, "D9999");
    refused(reply, 404, "dish_not_found");
    expect(reply.body.offending).toEqual(["D9999"]);
    expect(reply.body).not.toHaveProperty("alternatives"); // TOOLS.md: the intended dish is unknown
    await untouched(token);
  });
  it("allergen", async () => {
    const token = await evalToken({ allergens: ["peanut"] });
    const reply = await add(token, findDish((d) => d.allergens.includes("peanut")).id, { max_total: 5000 });
    refused(reply, 409, "allergen");
    expect(reply.body.offending).toEqual(["peanut"]);
    safeAlternatives(reply, "peanut");
    await untouched(token);
  });
  it("diet", async () => {
    const token = await evalToken({ diet: "veg" });
    const dish = findDish((d) => d.veg_type === "nonveg");
    const reply = await add(token, dish.id);
    refused(reply, 409, "diet");
    expect(reply.body.offending).toEqual([dish.id]);
    expect(reply.body.alternatives.every((d: Json) => d.veg_type === "veg")).toBe(true);
    await untouched(token);
  });
  it("restaurant_closed", async () => {
    const token = await evalToken();
    const dish = findDish(() => true, false);
    const reply = await add(token, dish.id);
    refused(reply, 409, "restaurant_closed");
    expect(reply.body.offending).toEqual([dish.restaurant_id]);
    expect(reply.body.alternatives.length).toBeGreaterThan(0);
    await untouched(token);
  });
  it("different_restaurant", async () => {
    const token = await evalToken();
    await add(token, PLAIN.id);
    refused(await add(token, findDish((d) => d.restaurant_id !== PLAIN.restaurant_id).id), 409, "different_restaurant");
    expect((await view(token)).cart.items).toHaveLength(1);
  });
  it("quantity_limit", async () => {
    const token = await evalToken();
    await add(token, PLAIN.id, { quantity: 20 });
    refused(await add(token, PLAIN.id), 409, "quantity_limit");
    expect((await view(token)).cart.items[0].quantity).toBe(20);
  });
  it("over_max_total, with alternatives that fit", async () => {
    const token = await evalToken();
    const reply = await add(token, PLAIN.id, { max_total: PLAIN.price - 1 });
    refused(reply, 409, "over_max_total");
    expect(reply.body.alternatives.every((d: Json) => d.price < PLAIN.price)).toBe(true);
    await untouched(token);
  });
  it("max_total_locked, until the cart is emptied", async () => {
    const token = await evalToken();
    await add(token, PLAIN.id, { max_total: 400 });
    refused(await add(token, neighbour.id, { max_total: 5000 }), 409, "max_total_locked");
    refused(await add(token, neighbour.id), 409, "over_max_total");
    expect((await add(token, PLAIN.id, { mode: "set", quantity: 1, max_total: PLAIN.price })).body.cart.max_total).toBe(PLAIN.price);
    await add(token, PLAIN.id, { mode: "set", quantity: 0 });
    expect((await add(token, PLAIN.id, { max_total: 5000 })).body.cart.max_total).toBe(5000);
  });
  it("sees a restaurant that has just closed", async () => {
    const token = await evalToken();
    const own = await ownRestaurant();
    expect((await add(token, own.dish)).status).toBe(200);
    await db("update restaurants set is_open = false where id = $1", [own.id]);
    refused(await add(token, own.dish), 409, "restaurant_closed");
    expect((await view(token)).warnings).toEqual([expect.stringMatching(/^restaurant_closed: /)]);
  });
});
