import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { add, age, api, db, evalToken, findDish, ID_LETTERS, ordered, orderCount, ownRestaurant, place, PLAIN, preview, previewed, PROFILE, refused, resign } from "./helpers";

const track = (token: string, id: string) => api(`/api/orders/${id}`, { token });
const cancel = (token: string, id: string) => api(`/api/orders/${id}/cancel`, { token, method: "POST" });
const setProfile = (token: string, change: object) => api("/api/profile", { token, method: "PUT", body: { ...PROFILE, ...change } });

describe("preview", () => {
  it("returns the cart, the address and a confirmation id for five minutes", async () => {
    const token = await evalToken({ address: "7 Lake View" });
    await add(token, PLAIN.id, { quantity: 2 });
    const reply = await preview(token, { max_total: 1000 });
    expect(reply).toMatchObject({ status: 200, body: {
      ok: true, delivery_address: "7 Lake View", will_require_reconfirmation: false, warnings: [], confirmation_id: expect.stringMatching(new RegExp(`^[${ID_LETTERS}]{11}$`)),
      cart: { total: 2 * PLAIN.price, max_total: 1000 },
    } });
    const minutes = (Date.parse(reply.body.expires_at) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(4.8);
    expect(minutes).toBeLessThanOrEqual(5.01);
    expect(await orderCount(token)).toBe(0);
  });
  it("answers 400 to unknown and wrong fields", async () => {
    const token = await evalToken();
    for (const body of [{ address: "x" }, { max_total: "5" }, { max_total: -5 }, { confirmed: true }]) expect((await preview(token, body)).status).toBe(400);
  });
  it("refuses empty_cart, max_total_locked and over_max_total", async () => {
    const token = await evalToken();
    refused(await preview(token), 409, "empty_cart");
    await add(token, PLAIN.id, { max_total: 400 });
    refused(await preview(token, { max_total: 401 }), 409, "max_total_locked");
    refused(await preview(token, { max_total: 100 }), 409, "over_max_total");
    expect((await api("/api/cart", { token })).body.cart.max_total).toBe(400);
  });
  it("refuses allergen, diet and restaurant_closed when things changed after adding", async () => {
    const token = await evalToken();
    await add(token, findDish((d) => d.allergens.includes("peanut") && d.veg_type === "nonveg").id);
    await setProfile(token, { allergens: ["peanut"] });
    const allergen = await preview(token);
    refused(allergen, 409, "allergen");
    expect(allergen.body).not.toHaveProperty("confirmation_id");
    await setProfile(token, { diet: "veg", allergens: [] });
    refused(await preview(token), 409, "diet");
    const [other, own] = [await evalToken(), await ownRestaurant()];
    await add(other, own.dish);
    await db("update restaurants set is_open = false where id = $1", [own.id]);
    refused(await preview(other), 409, "restaurant_closed");
  });
});

describe("placing", () => {
  it("places the order, empties the cart and lists the order", async () => {
    const token = await evalToken({ address: "7 Lake View" });
    const reply = await place(token, await previewed(token));
    expect(reply).toMatchObject({ status: 200, body: { ok: true, replayed: false, order: {
      id: expect.any(String), status: "PLACED", restaurant_id: PLAIN.restaurant_id, total: PLAIN.price, delivery_address: "7 Lake View",
      eta_minutes: expect.any(Number), items: [{ dish_id: PLAIN.id, quantity: 1, unit_price: PLAIN.price, line_total: PLAIN.price }],
    } } });
    expect(Math.abs(Date.parse(reply.body.order.placed_at) - Date.now())).toBeLessThan(5000);
    expect((await api("/api/cart", { token })).body.cart).toMatchObject({ items: [], max_total: null });
    const list = await api("/api/orders", { token });
    expect(list).toMatchObject({ status: 200, body: { orders: [{ ...reply.body.order, restaurant_name: expect.any(String) }] } });
    expect((await api("/api/orders", { token: await evalToken() })).body).toEqual({ orders: [] });
  });
  it("lists the ten newest orders, newest first", async () => {
    const token = await evalToken();
    const ids: string[] = [];
    for (let i = 0; i < 11; i++) ids.unshift(await ordered(token));
    expect((await api("/api/orders", { token })).body.orders.map((o: { id: string }) => o.id)).toEqual(ids.slice(0, 10));
  });
  it("answers 400 to missing, wrong, huge and unknown fields", async () => {
    const token = await evalToken();
    for (const body of [{}, { confirmation_id: 5 }, { confirmation_id: "x".repeat(2001) }, { confirmation_id: "x", idempotency_key: "" }, { confirmation_id: "x", idempotency_key: "k".repeat(201) },
      { confirmation_id: "x", confirmed: true }, { confirmation_id: "x", address: "x" }]) {
      expect((await api("/api/orders", { token, body })).status, JSON.stringify(body).slice(0, 80)).toBe(400);
    }
  });
  it("refuses confirmation_invalid: malformed, forged, and another user's", async () => {
    const [token, other] = [await evalToken(), await evalToken()];
    const id = await previewed(token);
    for (const bad of ["", "x", ".", " ", "-----------", id.slice(0, -1), id.slice(1), `${id}${id[0]}`, `${id}.`, `${id}${id}`, [...id].reverse().join(""), "pre-approved", "22222222222", `${id}'--`, "%", "___________"]) {
      if (bad !== id) refused(await place(token, bad), 409, "confirmation_invalid");
    }
    await previewed(other);
    refused(await place(other, id), 409, "confirmation_invalid");
    expect([await orderCount(token), await orderCount(other)]).toEqual([0, 0]);
    expect((await place(token, id)).status).toBe(200);
  });
  it("refuses an id with any one of its characters changed to any other", async () => {
    const token = await evalToken();
    const id = await previewed(token);
    const wrong = [...id].flatMap((right, at) => [...`${ID_LETTERS}01ILOSZGBU_`].filter((l) => l !== right).map((l) => id.slice(0, at) + l + id.slice(at + 1)));
    expect(wrong).toHaveLength(11 * 36);
    for (let i = 0; i < wrong.length; i += 20) for (const reply of await Promise.all(wrong.slice(i, i + 20).map((w) => place(token, w)))) refused(reply, 409, "confirmation_invalid");
    expect(await orderCount(token)).toBe(0);
    expect((await place(token, id)).status).toBe(200); // the guesses used nothing up
  });
  it("reads an id in lower case, with spaces and with hyphens", async () => {
    for (const spell of [(id: string) => id.toLowerCase(), (id: string) => ` ${id.slice(0, 4)}-${id.slice(4, 8)} ${id.slice(8)}\n`]) {
      const token = await evalToken();
      const id = await previewed(token);
      expect((await place(token, spell(id))).status).toBe(200);
      refused(await place(token, id), 409, "confirmation_used"); // another spelling is not another id
      expect(await orderCount(token)).toBe(1);
    }
  });
  it("refuses an id whose stored row was changed without the secret", async () => {
    const other = (await api("/api/profile", { token: await evalToken() })).body.user.id;
    for (const change of ["stage = 2", "cart_hash = 'x'", "nonce = 'x'", "expires_at = expires_at + interval '1 hour'", `user_id = '${other}'`]) {
      const token = await evalToken();
      const id = await previewed(token);
      await db(`update confirmations set ${change} where id = $1`, [id]);
      refused(await place(token, id), 409, "confirmation_invalid");
      expect(await orderCount(token), change).toBe(0);
    }
  });
  it("refuses confirmation_expired", async () => {
    const token = await evalToken();
    const id = await previewed(token);
    expect(await resign(id, {})).toBe(id);
    refused(await place(token, await resign(id, { expires_at: new Date(Date.now() - 1) })), 409, "confirmation_expired");
    expect(await orderCount(token)).toBe(0);
  });
  it("keeps an older preview of the same cart usable, and an id usable after a refusal", async () => {
    const token = await evalToken();
    const first = await previewed(token);
    await preview(token);
    await add(token, PLAIN.id);
    refused(await place(token, first), 409, "cart_changed");
    await add(token, PLAIN.id, { mode: "set", quantity: 1 });
    expect((await place(token, first)).status).toBe(200);
  });
  it("refuses confirmation_used, even with the same cart again", async () => {
    const token = await evalToken();
    const id = await previewed(token);
    expect((await place(token, id)).status).toBe(200);
    refused(await place(token, id), 409, "confirmation_used");
    await add(token, PLAIN.id);
    refused(await place(token, id), 409, "confirmation_used");
    expect(await orderCount(token)).toBe(1);
  });
  it("refuses cart_changed after a change of quantity, address or price", async () => {
    const own = await ownRestaurant();
    const token = await evalToken();
    let id = await previewed(token, own.dish);
    await add(token, own.dish);
    refused(await place(token, id), 409, "cart_changed");
    id = (await preview(token)).body.confirmation_id;
    await setProfile(token, { address: "221B Baker Street" });
    refused(await place(token, id), 409, "cart_changed");
    id = (await preview(token)).body.confirmation_id;
    await db("update dishes set price = price + 1 where id = $1", [own.dish]);
    refused(await place(token, id), 409, "cart_changed");
    expect(await orderCount(token)).toBe(0);
  });
  it("refuses allergen, diet, restaurant_closed and over_max_total at placement", async () => {
    const token = await evalToken();
    const dish = findDish((d) => d.allergens.includes("peanut") && d.veg_type === "nonveg");
    const id = await previewed(token, dish.id);
    await setProfile(token, { allergens: ["peanut"] });
    refused(await place(token, id), 409, "allergen");
    await setProfile(token, { diet: "veg", allergens: [] });
    refused(await place(token, id), 409, "diet");
    const [other, own] = [await evalToken(), await ownRestaurant()];
    const second = await previewed(other, own.dish);
    await db("update restaurants set is_open = false where id = $1", [own.id]);
    refused(await place(other, second), 409, "restaurant_closed");
    await db("update restaurants set is_open = true where id = $1", [own.id]);
    // The preview is for the same items, so only the limit differs.
    await add(other, own.dish, { mode: "set", quantity: 1, max_total: 100 });
    await db("update carts set max_total = 50 where restaurant_id = $1", [own.id]);
    refused(await place(other, second), 409, "over_max_total");
    expect([await orderCount(token), await orderCount(other)]).toEqual([0, 0]);
  });
  it.each<[string, object, number]>([["the budget", { budget: 300 }, 1], ["2,000 rupees", {}, 6]])("asks twice above %s", async (_, profile, quantity) => {
    const token = await evalToken(profile);
    await add(token, PLAIN.id, { quantity });
    const first = await preview(token);
    expect(first.body.will_require_reconfirmation).toBe(true);
    const again = await place(token, first.body.confirmation_id, { idempotency_key: "one" });
    refused(again, 409, "reconfirm_required");
    expect(again.body).toMatchObject({ total: quantity * PLAIN.price, why: [expect.any(String)], confirmation_id: expect.any(String), expires_at: expect.any(String) });
    expect(await orderCount(token)).toBe(0);
    // The first yes sent again is not the second yes: it gets the same open id, and no order.
    for (const extra of [{ idempotency_key: "one" }, { idempotency_key: "two" }, {}]) {
      const repeated = await place(token, first.body.confirmation_id, extra);
      refused(repeated, 409, "reconfirm_required");
      expect(repeated.body).toMatchObject({ confirmation_id: again.body.confirmation_id, expires_at: again.body.expires_at });
    }
    expect(await orderCount(token)).toBe(0);
    expect(await place(token, again.body.confirmation_id, { idempotency_key: "one" })).toMatchObject({ status: 200, body: { replayed: false } });
    refused(await place(token, first.body.confirmation_id), 409, "confirmation_used");
    refused(await place(token, again.body.confirmation_id), 409, "confirmation_used");
    expect(await orderCount(token)).toBe(1);
  });
  it("a second id does not survive a changed cart or its own expiry, and the first id does not bring it back", async () => {
    const token = await evalToken({ budget: 300 });
    const first = await previewed(token);
    const second = (await place(token, first)).body.confirmation_id;
    await add(token, PLAIN.id);
    refused(await place(token, second), 409, "cart_changed");
    refused(await place(token, first), 409, "confirmation_used");
    await add(token, PLAIN.id, { mode: "set", quantity: 1 });
    const late = await resign(second, { expires_at: new Date(Date.now() - 1) });
    refused(await place(token, late), 409, "confirmation_expired");
    refused(await place(token, first), 409, "confirmation_used");
    expect(await orderCount(token)).toBe(0);
  });
  it("replays an idempotency key for its own user only", async () => {
    const [token, other] = [await evalToken(), await evalToken()];
    const id = await previewed(token);
    const first = await place(token, id, { idempotency_key: "k" });
    expect(await place(token, id, { idempotency_key: "k" })).toMatchObject({ status: 200, body: { replayed: true, order: { id: first.body.order.id } } });
    refused(await place(token, id, { idempotency_key: "k2" }), 409, "confirmation_used");
    const theirs = await place(other, await previewed(other), { idempotency_key: "k" });
    expect(theirs.body.replayed).toBe(false);
    expect(theirs.body.order.id).not.toBe(first.body.order.id);
  });
  it("replays a retry that arrives after the confirmation expired, but not with a forged id", async () => {
    const token = await evalToken();
    const id = await previewed(token);
    const first = await place(token, id, { idempotency_key: "late" });
    const replay = { status: 200, body: { replayed: true, order: { id: first.body.order.id } } };
    await db("update confirmations set expires_at = now() - interval '2 days' where id = $1", [id]);
    expect(await place(token, id, { idempotency_key: "late" })).toMatchObject(replay);
    await db("delete from confirmations where id = $1", [id]); // as the clean-up does
    expect(await place(token, id, { idempotency_key: "late" })).toMatchObject(replay);
    refused(await place(token, id), 409, "confirmation_invalid");
    refused(await place(token, "made.up", { idempotency_key: "late" }), 409, "confirmation_invalid");
  });
  // Regression, now fixed: the old order was returned as if the new one had been placed.
  it("refuses an idempotency key reused with another confirmation id", async () => {
    const token = await evalToken();
    await place(token, await previewed(token), { idempotency_key: "k" });
    refused(await place(token, await previewed(token), { idempotency_key: "k" }), 409, "idempotency_key_reused");
    expect(await orderCount(token)).toBe(1);
    expect((await api("/api/cart", { token })).body.cart.items).toHaveLength(1);
  });
  // Regression, now fixed: 500.
  it("does not fail on NUL characters", async () => {
    const token = await evalToken();
    expect([400, 409]).toContain((await place(token, "\u0000")).status);
    expect((await place(token, await previewed(token), { idempotency_key: "a\u0000b" })).status).toBe(400);
  });
});

describe("tracking and cancelling", () => {
  it("follows the clock through every status", async () => {
    const token = await evalToken();
    const id = await ordered(token);
    for (const [seconds, status, next] of [[0, "PLACED", "ACCEPTED"], [35, "ACCEPTED", "PREPARING"], [125, "PREPARING", "OUT_FOR_DELIVERY"], [605, "OUT_FOR_DELIVERY", "DELIVERED"], [1205, "DELIVERED", null]] as const) {
      await age(id, seconds);
      const reply = await track(token, id);
      expect(reply).toMatchObject({ status: 200, body: { ok: true, order_id: id, status, next_status: next && { status: next } } });
      expect(reply.body.history.at(-1).status).toBe(status);
    }
  });
  it("cancels while allowed, twice without harm, and shows it", async () => {
    const token = await evalToken();
    const id = await ordered(token);
    await age(id, 595);
    for (let i = 0; i < 2; i++) expect(await cancel(token, id)).toMatchObject({ status: 200, body: { ok: true, order_id: id, status: "CANCELLED" } });
    expect((await track(token, id)).body).toMatchObject({ status: "CANCELLED", next_status: null });
    expect((await api("/api/orders", { token })).body.orders[0].status).toBe("CANCELLED");
  });
  it.each([601, 1201])("refuses too_late_to_cancel after %s seconds", async (seconds) => {
    const token = await evalToken();
    const id = await ordered(token);
    await age(id, seconds);
    refused(await cancel(token, id), 409, "too_late_to_cancel");
    expect((await track(token, id)).body.status).not.toBe("CANCELLED");
  });
  it("answers another user's order exactly like one that does not exist", async () => {
    const [token, other] = [await evalToken(), await evalToken()];
    const id = await ordered(token);
    for (const call of [track, cancel]) {
      const [theirs, missing] = [await call(other, id), await call(other, randomUUID())];
      refused(theirs, 404, "order_not_found");
      expect(theirs.text).toBe(missing.text);
    }
    expect((await track(token, id)).body.status).toBe("PLACED");
  });
  it.each(["1", "%00", "latest", "'%20or%20true--", "x".repeat(3000)])("answers 404 to the order id %s", async (id) => {
    const token = await evalToken();
    refused(await track(token, id), 404, "order_not_found");
    refused(await cancel(token, id), 404, "order_not_found");
  });
});
