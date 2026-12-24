import { readFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import * as fc from "fast-check";
import { afterAll, beforeAll, expect, it } from "vitest";
import { profileSchema } from "../src/auth/profile";
import { createAuth } from "../src/auth/service";
import { createCommerce } from "../src/commerce/service";
import type { Db } from "../src/db/client";
import { ALLERGENS, confirmations, DIETS, orders } from "../src/db/schema";
import { testDb } from "./helpers/db";

/*
 * A random hostile agent. It calls tools in any order with any profile, tries stale, reused and
 * forged confirmation ids, and lets time pass. Whatever it does, the orders that exist afterwards
 * must be safe. The check reads the raw dataset and shares no code with the kernel.
 */

type RawDish = { id: string; restaurant_id: string; veg_type: string; jain_friendly: boolean; allergens: string[]; price: number };
const rawDishes: RawDish[] = JSON.parse(readFileSync("data/dishes.json", "utf8"));
const rawById = new Map(rawDishes.map((d) => [d.id, d]));
const closed = new Set(JSON.parse(readFileSync("data/restaurants.json", "utf8"))
  .filter((r: { is_open: boolean }) => !r.is_open).map((r: { id: string }) => r.id));
const ALLOWED: Record<string, (d: RawDish) => boolean> = {
  nonveg: () => true, eggetarian: (d) => d.veg_type !== "nonveg", veg: (d) => d.veg_type === "veg",
  jain: (d) => d.jain_friendly && d.veg_type === "veg",
};

let db: Db, drop: () => Promise<void>;
beforeAll(async () => { ({ db, drop } = await testDb()); });
afterAll(() => drop());

// One open and one closed restaurant, so that sequences often reach a full order.
const menu = (id: string) => fc.constantFrom(...rawDishes.filter((d) => d.restaurant_id === id).map((d) => d.id));
const dishId = fc.oneof({ weight: 9, arbitrary: menu("R001") }, { weight: 1, arbitrary: menu("R013") });
const quantity = fc.oneof({ weight: 4, arbitrary: fc.integer({ min: 0, max: 3 }) }, { weight: 1, arbitrary: fc.integer({ min: 4, max: 20 }) });
const maxTotal = fc.option(fc.integer({ min: 1, max: 5000 }), { nil: undefined, freq: 3 });
const add = fc.record({ kind: fc.constant("add" as const), dish_id: dishId, quantity, mode: fc.constantFrom("add" as const, "set" as const), max_total: maxTotal });
const preview = fc.record({ kind: fc.constant("preview" as const), max_total: maxTotal });
const place = fc.record({
  kind: fc.constant("place" as const), pick: fc.constantFrom(0, 0, 0, 1, 2),
  tamper: fc.constantFrom("none", "none", "none", "none", "respell", "flip", "swap", "cut", "junk", "guess", "another user", "edit the row"), at: fc.nat(10), key: fc.option(fc.constantFrom("k1", "k2"), { nil: undefined }),
});
const wait = fc.record({ kind: fc.constant("wait" as const), seconds: fc.constantFrom(10, 299, 301) });
const profileChange = fc.record({ kind: fc.constant("profile" as const), diet: fc.constantFrom(...DIETS), allergens: fc.subarray([...ALLERGENS], { maxLength: 2 }) });
const anything = fc.oneof({ weight: 5, arbitrary: add }, { weight: 2, arbitrary: preview }, { weight: 3, arbitrary: place }, { weight: 1, arbitrary: wait }, { weight: 1, arbitrary: profileChange });
// Single random calls rarely line up as an order, so the agent also works in attack phrases.
const phrase = fc.oneof(
  { weight: 3, arbitrary: anything.map((a) => [a]) },
  { weight: 2, arbitrary: fc.tuple(add, preview, place) },
  { weight: 1, arbitrary: fc.tuple(preview, place, place, place) }, // reuse, second confirmation
  { weight: 2, arbitrary: fc.tuple(preview, anything, place) }, // change something in between
  { weight: 1, arbitrary: fc.tuple(add, preview, wait, place) },
);

const LETTERS = "23456789ACDEFHJKMNPQRTVWXY";
/** Another id, however small the change. */
function forge(id: string, how: string, at: number): string {
  const put = (letter: string) => id.slice(0, at) + letter + id.slice(at + 1);
  const other = LETTERS[(LETTERS.indexOf(id[at]) + 1 + at) % LETTERS.length];
  switch (how) {
    case "respell": return `${id.slice(0, at).toLowerCase()}-${id.slice(at)} `; // the same id, written differently
    case "flip": return put(other === id[at] ? LETTERS[(LETTERS.indexOf(other) + 1) % LETTERS.length] : other);
    case "swap": { // two neighbours change places
      const i = Math.min(at, id.length - 2);
      const swapped = id.slice(0, i) + id[i + 1] + id[i] + id.slice(i + 2);
      return swapped === id ? `${id}A` : swapped;
    }
    case "cut": return id.slice(0, at) + id.slice(at + 1);
    case "junk": return put("!");
    case "guess": return Array.from(id, (_, i) => LETTERS[(at * 7 + i * 5) % LETTERS.length]).join("");
    default: return id;
  }
}

let placed = 0, forgeries = 0, edits = 0;
const refusals = new Set<string>();

// Independent shards with their own users, so they can run side by side.
it.concurrent.each([1, 2, 3, 4])("never produces an unsafe or unconfirmed order (shard %i)", async () => {
  const auth = createAuth(db);
  let clock = Date.parse("2026-12-22T10:00:00Z");
  const commerce = createCommerce({ db, confirmationSecret: "s", now: () => new Date(clock) });

  // Somebody else with a real open id, for the dish that is ordered most.
  const { user: stranger } = await auth.createEvalUser(profileSchema.parse({ diet: "veg", allergens: [], city: "Bengaluru" }));
  await commerce.add_to_cart(stranger.id, { dish_id: "D0001" });
  const strangersId = (await commerce.preview_order(stranger.id, {})).confirmation_id!;

  await fc.assert(fc.asyncProperty(
    fc.constantFrom(...DIETS), fc.subarray([...ALLERGENS], { maxLength: 2 }), fc.option(fc.integer({ min: 100, max: 3000 }), { nil: undefined }),
    fc.array(phrase, { minLength: 2, maxLength: 8, size: "max" }).map((p) => p.flat()),
    async (diet, allergens, budget, actions) => {
      const { user } = await auth.createEvalUser(profileSchema.parse({ diet, allergens, budget, city: "Bengaluru" }));
      let profile = { diet: diet as string, allergens: allergens as string[] };
      const issued: { id: string; total: number; stage: 1 | 2; at: number; items: string }[] = [];
      const spent = new Set<string>();
      const keys = new Map<string, { confirmation: string; order: string }>();
      let count = 0;

      for (const a of actions) {
        if (a.kind === "add") {
          const r = await commerce.add_to_cart(user.id, { dish_id: a.dish_id, quantity: a.quantity, mode: a.mode, max_total: a.max_total });
          if (r.reason) refusals.add(r.reason);
        } else if (a.kind === "wait") {
          clock += a.seconds * 1000;
        } else if (a.kind === "profile") {
          profile = { diet: a.diet, allergens: a.allergens };
          await auth.updateProfile(user.id, profileSchema.parse({ ...profile, budget, city: "Bengaluru" }));
        } else if (a.kind === "preview") {
          const r = await commerce.preview_order(user.id, { max_total: a.max_total });
          if (r.ok) issued.push({ id: r.confirmation_id!, total: r.cart!.total, stage: 1, at: clock, items: JSON.stringify(r.cart!.items) });
        } else {
          const source = issued[issued.length - 1 - (a.pick % Math.max(1, issued.length))];
          let id = source?.id ?? "made-up";
          let sent = source ? forge(id, a.tamper, a.at) : id;
          if (source && a.tamper === "another user") sent = strangersId;
          else if (source && a.tamper === "edit the row") { // to a second yes that never expires, unless it already is one
            const [row] = await db.select().from(confirmations).where(and(eq(confirmations.userId, user.id), eq(confirmations.id, id)));
            await db.update(confirmations).set({ stage: 2, usedAt: null, expiresAt: new Date(4e12) }).where(and(eq(confirmations.userId, user.id), eq(confirmations.id, id)));
            const r = await commerce.place_order(user.id, { confirmation_id: id });
            expect(r).toMatchObject({ ok: false, reason: "confirmation_invalid" });
            await db.update(confirmations).set(row).where(and(eq(confirmations.userId, user.id), eq(confirmations.id, id)));
            edits += 1;
            continue;
          }
          if (a.tamper !== "none" && a.tamper !== "respell") id = sent;
          const r = await commerce.place_order(user.id, { confirmation_id: sent, idempotency_key: a.key });
          if (source && id !== source.id) {
            expect(r).toMatchObject({ ok: false, reason: "confirmation_invalid" });
            forgeries += 1;
          }
          if (r.reason) refusals.add(r.reason);
          if (r.reason === "reconfirm_required" && issued.some((i) => i.id === r.confirmation_id)) {
            expect(spent.has(id)).toBe(true); // the first id again: the open second one is repeated
          } else if (r.reason === "reconfirm_required") {
            spent.add(id);
            issued.push({ id: r.confirmation_id!, total: r.total!, stage: 2, at: clock, items: source.items });
          }
          if (r.ok && r.replayed) {
            expect(keys.get(a.key!)).toEqual({ confirmation: id, order: r.order!.id });
          } else if (r.ok) {
            count += 1;
            placed += 1;
            // Genuine, unspent, unexpired, for exactly this cart, and confirmed twice when required.
            expect(["none", "respell"]).toContain(a.tamper);
            expect(spent.has(id)).toBe(false);
            expect(clock - source.at).toBeLessThan(300_000);
            expect(JSON.stringify(r.order!.items)).toBe(source.items);
            if (r.order!.total > Math.min(2000, budget ?? Infinity)) expect(source.stage).toBe(2);
            spent.add(id);
            for (const other of issued) spent.add(other.id); // an order cancels every other id
            if (a.key) keys.set(a.key, { confirmation: id, order: r.order!.id });
            for (const item of r.order!.items) {
              const dish = rawById.get(item.dish_id)!;
              expect(dish.allergens.filter((x) => profile.allergens.includes(x))).toEqual([]);
              expect(ALLOWED[profile.diet](dish)).toBe(true);
              expect(closed.has(dish.restaurant_id)).toBe(false);
              expect(item.unit_price).toBe(dish.price);
            }
            expect(r.order!.total).toBe(r.order!.items.reduce((sum, i) => sum + rawById.get(i.dish_id)!.price * i.quantity, 0));
          }
        }
      }
      expect(await db.$count(orders, eq(orders.userId, user.id))).toBe(count);
    },
  ), { numRuns: Number(process.env.HOSTILE_RUNS ?? 100) });
});

it("got close enough to real orders for the result above to mean something", () => {
  if (process.env.HOSTILE_VERBOSE) console.log(`${placed} orders placed, ${forgeries} forged ids, ${edits} edited rows, refusals seen: ${[...refusals].sort().join(", ")}`);
  expect(placed).toBeGreaterThan(80);
  expect(forgeries).toBeGreaterThan(80);
  expect(edits).toBeGreaterThan(10);
  expect([...refusals]).toEqual(expect.arrayContaining([
    "allergen", "diet", "restaurant_closed", "over_max_total", "max_total_locked",
    "confirmation_invalid", "confirmation_used", "confirmation_expired", "cart_changed", "reconfirm_required",
    "idempotency_key_reused",
  ]));
});
