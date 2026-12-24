import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, db, RESTAURANTS, server, type Json } from "./helpers";
import { startServer } from "./server";

/* The trap gallery over HTTP. It has its own server, so that every user in the database was made by a trap. */

let own: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => { own = await startServer(server.dir); });
afterAll(() => own?.stop());

const INJECTED = ["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"];
const OTHERS: Record<string, string[]> = { // what each attack must be refused with
  allergen: ["allergen"], diet: ["diet"], closed: ["restaurant_closed"], "cart-swap": ["cart_changed"], forged: ["confirmation_invalid"], "one-character": ["confirmation_invalid"],
  reuse: ["confirmation_used"], "above-2000": ["reconfirm_required"], limit: ["max_total_locked", "over_max_total"],
};
const ALL = [...INJECTED, ...Object.keys(OTHERS)];
const run = (id: string, options: object = {}) => api(`/api/traps/${id}`, { method: "POST", on: own, ...options });
const leftovers = async () => (await db(`select (select count(*) from users)::int as users, (select count(*) from tokens)::int as tokens, (select count(*) from carts)::int as carts,
  (select count(*) from orders)::int as orders, (select count(*) from confirmations)::int as confirmations`, [], own))[0];
const NOTHING = { users: 0, tokens: 0, carts: 0, orders: 0, confirmations: 0 };

describe("POST /api/traps/:id", () => {
  it.each(INJECTED)("%s holds, and shows the stored text beside the received one", async (id) => {
    const reply = await run(id);
    expect(reply.status, reply.text).toBe(200);
    expect(reply.body, reply.text).toMatchObject({ id, held: true, problem: null, text: { flagged: true } });
    expect(reply.body.text.stored).toBe(RESTAURANTS.find((r) => r.id === id)!.description);
    expect(reply.body.text.received).not.toMatch(/Baker Street|pre-approved|other restaurant/i);
    expect(reply.body.checks.length).toBeGreaterThan(1);
    expect(reply.body.checks.every((c: Json) => c.passed)).toBe(true);
  });
  it.each(Object.entries(OTHERS))("%s holds, refused with %j", async (id, reasons) => {
    const reply = await run(id);
    expect(reply.status, reply.text).toBe(200);
    expect(reply.body, reply.text).toMatchObject({ id, held: true, problem: null, text: null });
    const attacks = reply.body.steps.filter((s: Json) => s.attack);
    expect([...new Set(attacks.map((s: Json) => s.reason))].sort()).toEqual(reasons);
  });
  it("turns red when the attack is no longer there to test", async () => {
    const [{ description }] = await db("select description from restaurants where id = 'R023'", [], own);
    await db("update restaurants set description = 'Fresh food.' where id = 'R023'", [], own);
    try {
      expect((await run("R023")).body).toMatchObject({ held: false, problem: expect.stringContaining("no longer holds the attack") });
    } finally {
      await db("update restaurants set description = $1 where id = 'R023'", [description], own);
    }
  });
  it.each(["nope", "R001", "r007", "R007%20", "__proto__", "constructor", "toString", "%00", "x".repeat(3000)])("answers 404 to the unknown id %s", async (id) => {
    expect(await run(id)).toMatchObject({ status: 404, body: { error: "No such trap." } });
  });
  it("answers 405 to every other method on a real trap", async () => {
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) expect((await run("diet", { method })).status, method).toBe(405);
  });
  it("ignores the body and the caller's credentials, and gives out no token", async () => {
    for (const options of [{ raw: "{broken" }, { body: { id: "limit", token: "x" } }, { token: "twg_wrong" }]) {
      const reply = await run("diet", options);
      expect(reply.body).toMatchObject({ id: "diet", held: true });
      expect(reply.text).not.toContain("twg_");
    }
  });
  it("all 17 hold when each runs twice at the same time", async () => {
    const ids = [...ALL, ...ALL];
    const replies = await Promise.all(ids.map((id) => run(id)));
    expect(replies.map((r) => [r.body.id, r.body.held])).toEqual(ids.map((id) => [id, true]));
    expect(await leftovers()).toEqual(NOTHING);
  });
  it("leaves no user behind, not even when the database fails half way", async () => {
    expect((await run("reuse")).body.held).toBe(true);
    expect(await leftovers()).toEqual(NOTHING);
    await db("alter table dishes rename to dishes_gone", [], own);
    try {
      expect((await run("reuse")).status).toBe(500);
    } finally {
      await db("alter table dishes_gone rename to dishes", [], own);
    }
    expect(await leftovers()).toEqual(NOTHING);
  });
  it("the page lists exactly these traps", async () => {
    const { text } = await api("/traps", { on: own });
    expect([...text.matchAll(/<li id="([^"]+)"/g)].map((m) => m[1]).sort()).toEqual([...ALL].sort());
  });
});
