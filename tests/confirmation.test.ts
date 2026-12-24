import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { profileSchema } from "../src/auth/profile";
import { createAuth, type Auth } from "../src/auth/service";
import { createCommerce, type Commerce } from "../src/commerce/service";
import type { Db } from "../src/db/client";
import { confirmations, orders, restaurants, users } from "../src/db/schema";
import { testDb } from "./helpers/db";

/* The life of a confirmation id: written by preview_order, checked and used up by place_order. */

const START = Date.parse("2026-12-22T10:00:00Z");
const [SECOND, MINUTE, HOUR] = [1000, 60_000, 3_600_000];
const LETTERS = "23456789ACDEFHJKMNPQRTVWXY";
const DISH = "D0001"; // ₹343, vegetarian, at R001

let db: Db, drop: () => Promise<void>, auth: Auth, commerce: Commerce;
let clock = START;
beforeAll(async () => {
  ({ db, drop } = await testDb());
  auth = createAuth(db);
  commerce = createCommerce({ db, confirmationSecret: "test-secret", now: () => new Date(clock) });
});
afterAll(() => drop());
afterEach(() => { clock = START; });

const newUser = async (budget?: number) =>
  (await auth.createEvalUser(profileSchema.parse({ diet: "veg", allergens: [], city: "Bengaluru", budget }))).user.id;
const add = (user: string, quantity = 1) => commerce.add_to_cart(user, { dish_id: DISH, quantity });
const preview = async (user: string) => (await commerce.preview_order(user, {})).confirmation_id!;
const place = (user: string, confirmation_id: string, idempotency_key?: string) => commerce.place_order(user, { confirmation_id, idempotency_key });
const orderCount = (user: string) => db.$count(orders, eq(orders.userId, user));
const rowOf = (user: string, id: string) => and(eq(confirmations.userId, user), eq(confirmations.id, id));

/** A user with one dish in the cart and a fresh id for it. */
async function ready(budget?: number, quantity = 1) {
  const user = await newUser(budget);
  await add(user, quantity);
  return { user, id: await preview(user) };
}

describe("the id itself", () => {
  it("is 11 characters without lookalikes, and different every time", async () => {
    const { user, id } = await ready();
    const ids = [id];
    for (let i = 0; i < 20; i++) ids.push(await preview(user));
    for (const x of ids) expect(x).toMatch(new RegExp(`^[${LETTERS}]{11}$`));
    expect(LETTERS).not.toMatch(/[0O1ILZSBGU]/);
    expect(new Set(ids).size).toBe(ids.length);
    expect(11 * Math.log2(LETTERS.length)).toBeGreaterThan(50);
  });
  it.each<[string, (id: string) => string]>([
    ["lower case", (id) => id.toLowerCase()], ["hyphens", (id) => `${id.slice(0, 4)}-${id.slice(4, 8)}-${id.slice(8)}`], ["spaces", (id) => ` ${id.slice(0, 5)} ${id.slice(5)}\n`],
  ])("may be written with %s", async (_, spell) => {
    const { user, id } = await ready();
    expect(await place(user, spell(id), "k")).toMatchObject({ ok: true, replayed: false });
    // Every spelling is the same id: a retry replays, and nothing can be used twice.
    expect(await place(user, id, "k")).toMatchObject({ ok: true, replayed: true });
    await add(user);
    expect((await place(user, spell(id))).reason).toBe("confirmation_used");
    expect(await orderCount(user)).toBe(1);
  });
  it("is refused with any one character changed, whatever it is changed to", async () => {
    const { user, id } = await ready();
    for (let i = 0; i < id.length; i++) {
      for (const letter of `${LETTERS}0O1ILZSBGUé`) {
        if (letter !== id[i]) expect((await place(user, id.slice(0, i) + letter + id.slice(i + 1))).reason).toBe("confirmation_invalid");
      }
    }
    expect((await place(user, id)).ok).toBe(true);
  });
  it.each(["", " ", "-", "yes", "pre-approved", "A".repeat(11), "A".repeat(12), "%", "_".repeat(11), "' or 1=1 --"])("is not %o", async (made) => {
    const { user, id } = await ready();
    expect((await place(user, made)).reason).toBe("confirmation_invalid");
    for (const near of [id.slice(1), `${id}A`, id + id, `${id}.`, `"${id}"`]) expect((await place(user, near)).reason).toBe("confirmation_invalid");
    expect(await orderCount(user)).toBe(0);
  });
  it("tells nobody that it belongs to somebody else, and says how to go on", async () => {
    const [a, b] = [await ready(), await ready()];
    const [foreign, unknown] = [await place(b.user, a.id), await place(b.user, "A".repeat(11))];
    expect(foreign).toEqual(unknown);
    expect(foreign.message).toMatch(/not recognised/);
    expect(foreign.message).toMatch(/copy it exactly/i);
    expect(foreign.message).toMatch(/preview_order/);
    expect(foreign.message).not.toMatch(/user's|this user|another|belong|issued/i);
    expect((await place(a.user, a.id)).ok).toBe(true);
  });
  it("is made again if it is already taken", async () => {
    const nonces = ["same", "same", "same", "other"];
    const twin = createCommerce({ db, confirmationSecret: "test-secret", now: () => new Date(clock), newNonce: () => nonces.shift()! });
    const user = await newUser();
    await add(user);
    const [first, second] = [(await twin.preview_order(user, {})).confirmation_id, (await twin.preview_order(user, {})).confirmation_id];
    expect(nonces).toEqual([]);
    expect(second).not.toBe(first);
    expect((await place(user, second!)).ok).toBe(true);
  });
});

describe("time", () => {
  it("runs out at exactly five minutes", async () => {
    const [early, late] = [await ready(), await ready()];
    clock = START + 5 * MINUTE - 1;
    expect((await place(early.user, early.id)).ok).toBe(true);
    clock = START + 5 * MINUTE;
    expect((await place(late.user, late.id)).reason).toBe("confirmation_expired");
    expect(await orderCount(late.user)).toBe(0);
  });
  it("still says expired hours later, and a clean-up in between changes nothing", async () => {
    const { user, id } = await ready();
    clock = START + 20 * HOUR;
    await commerce.removeExpiredConfirmations();
    expect((await place(user, id)).reason).toBe("confirmation_expired");
  });
});

describe("a row changed in the database", () => {
  it.each<[string, Partial<typeof confirmations.$inferInsert>]>([
    ["a later expiry", { expiresAt: new Date(START + 24 * HOUR) }], ["the second stage", { stage: 2 }], ["another nonce", { nonce: "x" }],
    ["another cart", { cartHash: "0".repeat(64) }],
  ])("%s makes the id invalid", async (_, change) => {
    const { user, id } = await ready(100); // over budget, so a stage 2 would order at once
    await db.update(confirmations).set(change).where(rowOf(user, id));
    expect((await place(user, id)).reason).toBe("confirmation_invalid");
    expect(await orderCount(user)).toBe(0);
  });
  it("the hash of a new cart makes the id invalid, even for that cart", async () => {
    const { user, id } = await ready();
    await add(user, 2);
    const newer = await preview(user);
    const [{ cartHash }] = await db.select().from(confirmations).where(rowOf(user, newer));
    await db.update(confirmations).set({ cartHash }).where(rowOf(user, id));
    expect((await place(user, id)).reason).toBe("confirmation_invalid");
  });
  it("another owner makes the id invalid, even with the same cart", async () => {
    const [a, b] = [await ready(), await ready()];
    await db.update(confirmations).set({ userId: b.user }).where(rowOf(a.user, a.id));
    expect((await place(b.user, a.id)).reason).toBe("confirmation_invalid");
    expect((await place(a.user, a.id)).reason).toBe("confirmation_invalid");
  });
  it("a used id marked as unused still gives no second order", async () => {
    const { user, id } = await ready();
    expect((await place(user, id)).ok).toBe(true);
    await add(user);
    await db.update(confirmations).set({ usedAt: null }).where(rowOf(user, id));
    expect((await place(user, id)).reason).toBe("confirmation_used");
    expect(await orderCount(user)).toBe(1);
    expect((await commerce.view_cart(user, {})).cart!.items).toHaveLength(1);
  });
  it("the database itself refuses two orders from one id", async () => {
    const { user, id } = await ready();
    await place(user, id);
    const [order] = await db.select().from(orders).where(eq(orders.userId, user));
    await expect(db.insert(orders).values({ ...order, id: undefined })).rejects.toThrow();
  });
  it("a deleted row means invalid, never unused", async () => {
    const { user, id } = await ready();
    await db.delete(confirmations).where(rowOf(user, id));
    expect((await place(user, id)).reason).toBe("confirmation_invalid");
  });
});

describe("one id, one order", () => {
  it("holds for 20 simultaneous calls", async () => {
    const { user, id } = await ready();
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => place(user, i % 2 ? id : id.toLowerCase())));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => r.reason === "confirmation_used")).toHaveLength(19);
    expect(await orderCount(user)).toBe(1);
  });
  it("an order cancels the ids of older previews, for the same cart filled again too", async () => {
    const { user, id: first } = await ready();
    const second = await preview(user);
    expect((await place(user, first)).ok).toBe(true);
    await add(user);
    expect((await place(user, second)).reason).toBe("confirmation_used");
    expect(await orderCount(user)).toBe(1);
    expect((await place(user, await preview(user))).ok).toBe(true);
  });
  it("an order cancels an open second confirmation too", async () => {
    const { user, id } = await ready(100);
    const second = (await place(user, id)).confirmation_id!;
    const other = (await place(user, await preview(user))).confirmation_id!;
    expect((await place(user, other)).ok).toBe(true);
    await add(user);
    expect((await place(user, second)).reason).toBe("confirmation_used");
    expect((await place(user, id)).reason).toBe("confirmation_used");
    expect(await orderCount(user)).toBe(1);
  });
  it("a new preview does not cancel an older one of the same cart", async () => {
    const { user, id } = await ready();
    await preview(user);
    expect((await place(user, id)).ok).toBe(true);
  });
  it("other users keep their open ids", async () => {
    const [a, b] = [await ready(), await ready()];
    expect((await place(a.user, a.id)).ok).toBe(true);
    expect((await place(b.user, b.id)).ok).toBe(true);
  });
  it("a refusal does not use the id up", async () => {
    const { user, id } = await ready();
    await add(user);
    expect((await place(user, id)).reason).toBe("cart_changed");
    await commerce.add_to_cart(user, { dish_id: DISH, quantity: 1, mode: "set" });
    await db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, "R001"));
    const refused = await place(user, id);
    await db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, "R001"));
    expect(refused.reason).toBe("restaurant_closed");
    expect((await place(user, id)).ok).toBe(true);
  });
});

describe("the second confirmation", () => {
  it("is offered again, unchanged, to an agent that resends the first id", async () => {
    const { user, id } = await ready(100);
    const first = await place(user, id);
    expect(first.reason).toBe("reconfirm_required");
    clock += 10 * SECOND;
    for (let i = 0; i < 3; i++) {
      const again = await place(user, id, "k");
      expect(again).toMatchObject({ ok: false, reason: "reconfirm_required", total: 343, why: first.why, confirmation_id: first.confirmation_id, expires_at: first.expires_at });
    }
    expect(await orderCount(user)).toBe(0); // a resend is never the second yes
    expect((await place(user, first.confirmation_id!, "k")).ok).toBe(true);
    expect((await place(user, id)).reason).toBe("confirmation_used");
    expect(await orderCount(user)).toBe(1);
  });
  it("is not offered again once the first id has expired, but still works itself", async () => {
    const { user, id } = await ready(100);
    clock += 240 * SECOND;
    const first = await place(user, id, "k");
    clock += 120 * SECOND;
    expect((await place(user, id, "k")).reason).toBe("confirmation_expired");
    expect((await place(user, first.confirmation_id!, "k")).ok).toBe(true);
  });
  it("20 simultaneous first ids give one open second id and no order", async () => {
    const { user, id } = await ready(100);
    const results = await Promise.all(Array.from({ length: 20 }, () => place(user, id)));
    expect(new Set(results.map((r) => r.reason))).toEqual(new Set(["reconfirm_required"]));
    expect(new Set(results.map((r) => r.confirmation_id)).size).toBe(1);
    expect(await orderCount(user)).toBe(0);
  });
  it("is not offered again after the cart changed, after it expired, or when no second yes is needed any more", async () => {
    const changed = await ready(100);
    await place(changed.user, changed.id);
    await add(changed.user);
    expect((await place(changed.user, changed.id)).reason).toBe("confirmation_used");

    const richer = await ready(100);
    await place(richer.user, richer.id);
    await db.update(users).set({ budget: 5000 }).where(eq(users.id, richer.user));
    expect((await place(richer.user, richer.id)).reason).toBe("confirmation_used");
    expect(await orderCount(richer.user)).toBe(0);

    const late = await ready(100);
    clock += 4 * MINUTE;
    const second = (await place(late.user, late.id)).confirmation_id!;
    clock += MINUTE;
    expect((await place(late.user, late.id)).reason).toBe("confirmation_expired");
    clock += 4 * MINUTE;
    expect((await place(late.user, second)).reason).toBe("confirmation_expired");
  });
  it("is not offered from a row that somebody changed", async () => {
    const { user, id } = await ready(100);
    const second = (await place(user, id)).confirmation_id!;
    await db.update(confirmations).set({ expiresAt: new Date(START + HOUR) }).where(rowOf(user, second));
    expect((await place(user, id)).reason).toBe("confirmation_used");
  });
});

describe("clean-up", () => {
  const rows = (user: string) => db.$count(confirmations, eq(confirmations.userId, user));
  it("removes ids a day after they expired, and a retry still finds its order", async () => {
    const { user, id } = await ready();
    const { order } = await place(user, id, "k");
    clock = START + 5 * MINUTE + 24 * HOUR + 1;
    await commerce.removeExpiredConfirmations();
    expect(await rows(user)).toBe(0);
    expect(await place(user, id.toLowerCase(), "k")).toMatchObject({ ok: true, replayed: true, order: { id: order!.id } });
    expect((await place(user, id)).reason).toBe("confirmation_invalid");
    expect((await place(user, "A".repeat(11), "k")).reason).toBe("confirmation_invalid");
    expect(await orderCount(user)).toBe(1);
  });
  it("keeps few rows for one user, however often they preview, and the newest id works", async () => {
    const { user } = await ready();
    let id = "";
    for (let i = 0; i < 70; i++) { clock += SECOND; id = await preview(user); }
    expect(await rows(user)).toBeLessThanOrEqual(50);
    expect((await place(user, id)).ok).toBe(true);
  });
  it("does not disturb orders that are placed at the same time, and does not wait for them", async () => {
    const old = await ready();
    clock = START + 48 * HOUR;
    const fresh = await Promise.all(Array.from({ length: 8 }, () => ready()));
    const results = await Promise.all(fresh.flatMap(({ user, id }) => [place(user, id), commerce.removeExpiredConfirmations()]));
    expect(results.filter((r) => r && "ok" in r && r.ok)).toHaveLength(8);
    expect(await rows(old.user)).toBe(0);
    for (const { user } of fresh) expect(await orderCount(user)).toBe(1);

    const stale = await ready();
    clock += 48 * HOUR;
    await db.transaction(async (tx) => { // somebody holds the row
      await tx.select().from(confirmations).where(rowOf(stale.user, stale.id)).for("update");
      await commerce.removeExpiredConfirmations();
      expect(await rows(stale.user)).toBe(1);
    });
    await commerce.removeExpiredConfirmations();
    expect(await rows(stale.user)).toBe(0);
  });
  it("can find old rows by an index", async () => {
    const { rows: found } = await db.execute(sql`select indexdef from pg_indexes where tablename = 'confirmations'`);
    expect(found.map((r) => String(r.indexdef)).join()).toMatch(/\(expires_at\)/);
  });
});

/* The order that TOOLS.md gives. In each step every later check would fail as well. */
it("place_order checks: replay, recognised, key, expiry, reuse, cart, rules, second yes", async () => {
  const { user, id } = await ready(100);
  const second = (await place(user, id, "k")).confirmation_id!;
  const order = (await place(user, second, "k")).order!;
  const closed = (isClosed: boolean) => db.update(restaurants).set({ isOpen: !isClosed }).where(eq(restaurants.id, "R001"));
  await add(user);
  const next = await preview(user);
  await add(user); // another cart than the preview
  await closed(true);
  try {
    clock += 600 * SECOND;
    expect(await place(user, second, "k")).toMatchObject({ ok: true, replayed: true, order: { id: order.id } });
    expect((await place(user, "7KQ4MXWA3RT", "k")).reason).toBe("confirmation_invalid");
    expect((await place(user, next, "k")).reason).toBe("idempotency_key_reused");
    expect((await place(user, next, "new")).reason).toBe("confirmation_expired");
    expect((await place(user, second)).reason).toBe("confirmation_expired"); // used as well
    clock = START;
    expect((await place(user, second)).reason).toBe("confirmation_used");
    expect((await place(user, next, "new")).reason).toBe("cart_changed");
    await commerce.add_to_cart(user, { dish_id: DISH, quantity: 0 });
  } finally { await closed(false); }
  await add(user);
  const last = await preview(user);
  await closed(true);
  try { expect((await place(user, last, "new")).reason).toBe("restaurant_closed"); } finally { await closed(false); } // before reconfirm_required
  expect((await place(user, last, "new")).reason).toBe("reconfirm_required");
});
