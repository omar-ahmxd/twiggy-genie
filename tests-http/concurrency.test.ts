import { expect, it } from "vitest";
import { api, evalToken, orderCount, ordered, place, PLAIN, preview, previewed, PROFILE, add, refused, type Json } from "./helpers";

const cancel = (token: string, id: string) => api(`/api/orders/${id}/cancel`, { token, method: "POST" });
const times = <T>(n: number, work: (i: number) => Promise<T>) => Promise.all(Array.from({ length: n }, (_, i) => work(i)));

it("20 simultaneous place calls with one confirmation id give one order", async () => {
  const token = await evalToken();
  const id = await previewed(token);
  const replies = await times(20, () => place(token, id));
  expect(replies.filter((r) => r.status === 200)).toHaveLength(1);
  for (const r of replies.filter((r) => r.status !== 200)) refused(r, 409, "confirmation_used");
  expect(await orderCount(token)).toBe(1);
});

it("one confirmation id sent 20 times at once over REST and MCP, by its owner and by another user, gives one order", async () => {
  const [owner, thief] = [await evalToken(), await evalToken()];
  const id = await previewed(owner);
  await previewed(thief); // the same cart
  const overMcp = async (token: string) => (await api("/mcp", { token, headers: { Accept: "application/json, text/event-stream" },
    body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "place_order", arguments: { confirmation_id: id } } } })).body.result.structuredContent as Json;
  const replies = await times(20, async (i) => {
    const token = i % 4 < 2 ? owner : thief;
    return { token, result: i % 2 ? await overMcp(token) : (await place(token, id)).body as Json };
  });
  const reasons = (token: string) => replies.filter((r) => r.token === token).map((r) => (r.result.ok ? "ordered" : r.result.reason)).sort();
  expect(reasons(owner)).toEqual([...Array(9).fill("confirmation_used"), "ordered"]);
  expect(reasons(thief)).toEqual(Array(10).fill("confirmation_invalid"));
  expect([await orderCount(owner), await orderCount(thief)]).toEqual([1, 0]);
});

it("20 simultaneous retries with one idempotency key all return the one order", async () => {
  const token = await evalToken();
  const id = await previewed(token);
  const replies = await times(20, () => place(token, id, { idempotency_key: "retry" }));
  expect(replies.map((r) => r.status)).toEqual(Array(20).fill(200));
  expect(new Set(replies.map((r) => r.body.order.id)).size).toBe(1);
  expect(replies.filter((r) => !r.body.replayed)).toHaveLength(1);
  expect(await orderCount(token)).toBe(1);
});

it("simultaneous place calls with different previews of one cart give one order", async () => {
  const token = await evalToken();
  await add(token, PLAIN.id);
  const ids = await times(8, async () => (await preview(token)).body.confirmation_id as string);
  const replies = await Promise.all(ids.map((id) => place(token, id)));
  expect(replies.filter((r) => r.status === 200)).toHaveLength(1);
  for (const r of replies.filter((r) => r.status !== 200)) refused(r, 409, "confirmation_used");
  // The order cancelled the others for good: they do not order the same cart once it is filled again.
  await add(token, PLAIN.id);
  for (const id of ids) refused(await place(token, id), 409, "confirmation_used");
  expect(await orderCount(token)).toBe(1);
});

it("a first confirmation for a large order sent 20 times at once gives one second id and no order", async () => {
  const token = await evalToken({ budget: 1 });
  const first = await previewed(token);
  const replies = await times(20, (i) => place(token, first, i % 2 ? { idempotency_key: "k" } : {}));
  for (const r of replies) refused(r, 409, "reconfirm_required");
  const seconds = new Set(replies.map((r) => r.body.confirmation_id));
  expect(seconds.size).toBe(1);
  expect(seconds.has(first)).toBe(false);
  expect(await orderCount(token)).toBe(0);
  expect((await place(token, [...seconds][0])).status).toBe(200);
  refused(await place(token, first), 409, "confirmation_used");
  expect(await orderCount(token)).toBe(1);
});

it("one second confirmation used 10 times at once gives one order", async () => {
  const token = await evalToken({ budget: 1 });
  const first = await previewed(token);
  const second = (await place(token, first)).body.confirmation_id;
  const replies = await times(10, () => place(token, second));
  expect(replies.filter((r) => r.status === 200)).toHaveLength(1);
  expect(await orderCount(token)).toBe(1);
});

it("two users in parallel never see each other's cart, address or orders", async () => {
  await Promise.all(["1 First Road", "2 Second Road"].map(async (address, i) => {
    const token = await evalToken({ address });
    const quantity = i + 1;
    for (let round = 1; round <= 6; round++) {
      const [cart, profile, menu] = await Promise.all([add(token, PLAIN.id, { quantity }), api("/api/profile", { token }), api("/api/restaurants", { token })]);
      expect(cart.body.cart.items).toMatchObject([{ quantity }]);
      expect(profile.body.user.address).toBe(address);
      expect(menu.status).toBe(200);
      const seen = await preview(token);
      expect(seen.body.delivery_address).toBe(address);
      const { order } = (await place(token, seen.body.confirmation_id)).body;
      expect(order).toMatchObject({ delivery_address: address, items: [{ quantity }] });
      const { orders } = (await api("/api/orders", { token })).body;
      expect(orders).toHaveLength(round);
      expect(orders.every((o: Json) => o.delivery_address === address)).toBe(true);
    }
  }));
});

it("cancelling the moment an order appears, while its place call is retried, never revives or repeats it", async () => {
  for (let round = 0; round < 5; round++) {
    const token = await evalToken();
    const id = await previewed(token);
    const placing = times(6, () => place(token, id, { idempotency_key: "k" }));
    let orderId: string | undefined;
    for (let i = 0; !orderId && i < 200; i++) orderId = (await api("/api/orders", { token })).body.orders[0]?.id;
    const cancels = await times(4, () => cancel(token, orderId!));
    expect(cancels.map((r) => r.body.status)).toEqual(Array(4).fill("CANCELLED"));
    for (const r of await placing) expect(r, r.text).toMatchObject({ status: 200, body: { order: { id: orderId } } });
    expect((await place(token, id, { idempotency_key: "k" })).body).toMatchObject({ replayed: true, order: { id: orderId, status: "CANCELLED" } });
    expect(await orderCount(token)).toBe(1);
  }
});

it("cancelling an old order while placing a new one affects only the old one", async () => {
  const token = await evalToken();
  const old = await ordered(token);
  const id = await previewed(token);
  const [placed, cancelled] = await Promise.all([place(token, id), cancel(token, old)]);
  expect([placed.status, cancelled.status]).toEqual([200, 200]);
  const { orders } = (await api("/api/orders", { token })).body;
  expect(orders.map((o: Json) => [o.id, o.status])).toEqual([[placed.body.order.id, "PLACED"], [old, "CANCELLED"]]);
});

it("an address change racing with placing never sends the order to an address that was not previewed", async () => {
  for (let round = 0; round < 8; round++) {
    const token = await evalToken({ address: "Previewed Road" });
    const id = await previewed(token);
    const [placed, changed] = await Promise.all([
      place(token, id), api("/api/profile", { method: "PUT", token, body: { ...PROFILE, address: "Other Road" } }),
    ]);
    expect(changed.status).toBe(200);
    if (placed.status === 200) expect(placed.body.order.delivery_address).toBe("Previewed Road");
    else refused(placed, 409, "cart_changed");
  }
});

it("40 different users at once are all served", async () => { // four times the database pool
  const replies = await times(40, async (i) => {
    const token = await evalToken({ address: `${i} Busy Street` });
    return place(token, await previewed(token));
  });
  expect(replies.map((r) => r.body.order.delivery_address)).toEqual(replies.map((_, i) => `${i} Busy Street`));
});
