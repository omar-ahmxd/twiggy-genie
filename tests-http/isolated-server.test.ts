import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { age, api, db, evalToken, openEvents, PLAIN, refused, server } from "./helpers";
import { startServer } from "./server";

/* These tests disturb the whole database, so they get a second server from the same build. */

let own: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => { own = await startServer(server.dir); });
afterAll(() => own?.stop());

it("refuses no_safe_match when nothing in the city is open", async () => {
  await db("update restaurants set is_open = false where city = 'Pune'", [], own);
  const token = await evalToken({ city: "Pune" }, own);
  refused(await api("/api/restaurants", { token, on: own }), 409, "no_safe_match");
  const reply = await api("/api/restaurants?query=Paneer%20Butter%20Masala", { token, on: own });
  refused(reply, 409, "no_safe_match");
  expect(reply.body.unavailable).toMatchObject([{ dish: "Paneer Butter Masala", reason: "restaurant_closed" }]);
});

it("recovers when the database drops every connection", async () => {
  const token = await evalToken({}, own);
  await db("select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()", [], own);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect((await api("/api/cart", { token, on: own })).status).toBe(200);
});

describe("150 open event streams", () => {
  type Stream = Awaited<ReturnType<typeof openEvents>>;
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const until = async (test: () => boolean | Promise<boolean>, ms: number) => { for (const end = Date.now() + ms; !(await test()) && Date.now() < end;) await wait(50); };
  const orderOf = async (token: string) => {
    await api("/api/cart", { token, on: own, body: { dish_id: PLAIN.id } });
    const { confirmation_id } = (await api("/api/orders/preview", { token, on: own, body: {} })).body;
    return (await api("/api/orders", { token, on: own, body: { confirmation_id } })).body.order.id as string;
  };
  /** When the app last asked the database anything, and how many connections it holds. */
  const activity = async () => (await db(`select coalesce(max(extract(epoch from query_start)), 0)::float8 as last, count(*)::int as connections
    from pg_stat_activity where datname = current_database() and backend_type = 'client backend' and pid <> pg_backend_pid()`, [], own))[0] as { last: number; connections: number };
  let token: string, id: string, streams: Stream[];
  beforeEach(async () => {
    token = await evalToken({}, own);
    id = await orderOf(token);
    await age(id, 130, own); // cancellable, and the next change is far away
    streams = await Promise.all(Array.from({ length: 150 }, () => openEvents(id, { token, on: own })));
    await until(() => streams.every((s) => s.events.length > 0), 10_000);
    expect(streams.filter((s) => s.events.length === 1)).toHaveLength(150);
  });
  afterEach(() => streams.forEach((s) => s.close()));

  it("leave the database pool free for everybody else, and all hear of a cancellation", async () => {
    for (let round = 0; round < 3; round++) {
      const times = await Promise.all(Array.from({ length: 20 }, async () => {
        const started = Date.now();
        expect((await api("/api/cart", { token, on: own })).status).toBe(200);
        return Date.now() - started;
      }));
      expect(Math.max(...times)).toBeLessThan(2000);
      await wait(700);
    }
    expect((await activity()).connections).toBeLessThanOrEqual(10);
    const other = await evalToken({}, own);
    expect(await orderOf(other)).toEqual(expect.any(String));
    expect((await api(`/api/orders/${id}/cancel`, { token, on: own, method: "POST" })).status).toBe(200);
    await until(() => streams.every((s) => s.events.length > 1), 4000);
    expect(streams.filter((s) => s.events.at(-1)!.data.status === "CANCELLED")).toHaveLength(150);
    await Promise.all(streams.map((s) => s.done));
  });
  it("stop asking the database once their readers have gone", async () => {
    const [before] = [await activity(), await wait(3000)];
    expect((await activity()).last, "the streams are not polling, so this test proves nothing").toBeGreaterThan(before.last);
    streams.forEach((s) => s.close());
    await wait(3000); // the longest pause between two looks at an order is 2 seconds
    const after = await activity();
    await wait(5000);
    // An idle connection closes after 5 seconds, and its last query goes with it. So it is this one, or 0.
    const later = await activity();
    expect([0, after.last]).toContain(later.last);
    await until(async () => (await activity()).connections === 0, 6000);
    expect((await activity()).connections, "idle connections stay open").toBe(0);
  });
});

it("answers a database failure with a bare 500", async () => {
  const token = await evalToken({}, own);
  await db("alter table dishes rename to dishes_gone", [], own);
  try {
    // api() also checks that no SQL or stack trace is in the reply.
    for (const reply of [await api("/api/restaurants/R001/menu", { token, on: own }), await api("/api/cart", { token, on: own })]) expect(reply.status).toBe(500);
    const reply = await api("/mcp", { token, on: own, headers: { Accept: "application/json, text/event-stream" },
      body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "view_cart", arguments: {} } } });
    expect(reply.body.result.isError).toBe(true);
  } finally {
    await db("alter table dishes_gone rename to dishes", [], own);
  }
});

// BUG: the stream's catch block never closes it, so the browser waits on a dead connection and EventSource never reconnects.
it("ends an event stream when the database fails, so that the browser reconnects", async () => {
  const token = await evalToken({}, own);
  await api("/api/cart", { token, on: own, body: { dish_id: PLAIN.id } });
  const { confirmation_id } = (await api("/api/orders/preview", { token, on: own, body: {} })).body;
  const { order } = (await api("/api/orders", { token, on: own, body: { confirmation_id } })).body;
  await age(order.id, 27, own); // the next look at the order is about 3 seconds away
  const stream = await openEvents(order.id, { token, on: own });
  const ended = stream.done.then(() => "ended", () => "ended");
  await db("alter table orders rename to orders_gone", [], own);
  try {
    expect(await Promise.race([ended, new Promise((resolve) => setTimeout(() => resolve("still open"), 10_000))])).toBe("ended");
  } finally {
    stream.close();
    await db("alter table orders_gone rename to orders", [], own);
  }
});
