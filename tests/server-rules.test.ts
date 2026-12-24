import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { profileSchema, profileUpdateSchema, signupSchema } from "../src/auth/profile";
import { createAuth, type Auth } from "../src/auth/service";
import { createCommerce, type Commerce } from "../src/commerce/service";
import { RATE_LIMITS } from "../src/config";
import { createDb, type Db } from "../src/db/client";
import { users } from "../src/db/schema";
import { createLimiter } from "../src/http/limiter";
import { limitChat } from "../src/http/limits";
import { logError } from "../src/http/log";
import { MissingSettingError } from "../src/server";
import { testDb } from "./helpers/db";

let db: Db, drop: () => Promise<void>, auth: Auth, commerce: Commerce;
beforeAll(async () => {
  ({ db, drop } = await testDb());
  auth = createAuth(db);
  commerce = createCommerce({ db, confirmationSecret: "s" });
});
afterAll(() => drop());
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
const newUser = async (more: object = {}) => (await auth.createEvalUser(profileSchema.parse({ diet: "nonveg", allergens: [], city: "Bengaluru", ...more }))).user;
const DOSA = "D0001", OTHER = "D0004"; // both at R001

describe("quantity 0", () => {
  it.each(["add", "set", undefined] as const)("removes the whole dish with mode %s, and says what is left", async (mode) => {
    const { id } = await newUser();
    await commerce.add_to_cart(id, { dish_id: DOSA, quantity: 3 });
    const { cart } = await commerce.add_to_cart(id, { dish_id: OTHER, quantity: 2 });
    const [gone, left] = [DOSA, OTHER].map((d) => cart!.items.find((i) => i.dish_id === d)!.name);
    const r = await commerce.add_to_cart(id, { dish_id: DOSA, quantity: 0, mode });
    expect(r).toMatchObject({ ok: true, message: `Removed ${gone}. The cart has: 2 x ${left} (${OTHER}).` });
    expect(r.cart!.items.map((i) => i.dish_id)).toEqual([OTHER]);
    expect(await commerce.add_to_cart(id, { dish_id: OTHER, quantity: 0, mode })).toMatchObject({ ok: true, message: `Removed ${left}. The cart is empty.`, cart: { items: [] } });
  });
  it.each(["add", "set"] as const)("with mode %s does not claim to have removed what was not there", async (mode) => {
    const { id } = await newUser();
    expect(await commerce.add_to_cart(id, { dish_id: DOSA, quantity: 0, mode })).toMatchObject({ ok: false, reason: "not_in_cart", message: "Nothing changed. The cart is empty." });
    const { cart } = await commerce.add_to_cart(id, { dish_id: DOSA });
    const r = await commerce.add_to_cart(id, { dish_id: OTHER, quantity: 0, mode });
    expect(r).toMatchObject({ ok: false, reason: "not_in_cart", offending: [OTHER], message: `Nothing changed. The cart has: 1 x ${cart!.items[0].name} (${DOSA}).`, cart: { items: [{ dish_id: DOSA }] } });
  });
  it("says dish_not_found for a dish that does not exist, as the table in TOOLS.md orders", async () => {
    const { id } = await newUser();
    for (const filled of [false, true]) {
      if (filled) await commerce.add_to_cart(id, { dish_id: DOSA });
      for (const mode of ["add", "set"] as const) expect(await commerce.add_to_cart(id, { dish_id: "D9999", quantity: 0, mode })).toMatchObject({ ok: false, reason: "dish_not_found", offending: ["D9999"] });
    }
    expect((await commerce.view_cart(id, {})).cart!.items).toHaveLength(1);
  });
});

it("a locked limit comes with the calls that lead out of it, and they work", async () => {
  const { id } = await newUser();
  await commerce.add_to_cart(id, { dish_id: DOSA, max_total: 400 });
  const locked = await commerce.add_to_cart(id, { dish_id: OTHER, max_total: 900 });
  expect(locked).toMatchObject({ ok: false, reason: "max_total_locked" });
  expect(locked.message).toMatch(/only if the user gave the limit of ₹900/i);
  const calls = [...locked.message!.matchAll(/add_to_cart (\{.*?\})/g)].map((m) => JSON.parse(m[1]));
  expect(calls).toEqual([{ dish_id: DOSA, quantity: 0 }, { dish_id: DOSA, quantity: 1, max_total: 900 }, { dish_id: OTHER, quantity: 1, max_total: 900 }]);
  for (const input of calls) expect((await commerce.add_to_cart(id, input)).ok).toBe(true);
  expect((await commerce.view_cart(id, {})).cart).toMatchObject({ max_total: 900, items: [{ quantity: 1 }, { quantity: 1 }] });
  expect((await commerce.preview_order(id, { max_total: 950 })).message).toContain(`add_to_cart {"dish_id":"${OTHER}","quantity":1,"max_total":950}`);
});

describe("a user who lifts the limit", () => {
  it.each([900, 1_000_000])("is not turned away with max_total %d: the message says that they may, and how", async (max_total) => {
    const { id } = await newUser();
    await commerce.add_to_cart(id, { dish_id: DOSA, max_total: 400 });
    const locked = await commerce.add_to_cart(id, { dish_id: OTHER, max_total });
    expect(locked.message).toMatch(/if the user raised or removed the limit, this is allowed: make these calls now/i);
    expect(locked.message).not.toMatch(/cannot be raised|not allowed/i);
    expect((await commerce.view_cart(id, {})).cart).toMatchObject({ max_total: 400, items: [{ quantity: 1 }] }); // the rule itself holds
    for (const [, input] of locked.message!.matchAll(/add_to_cart (\{.*?\})/g)) expect((await commerce.add_to_cart(id, JSON.parse(input))).ok).toBe(true);
    // The highest possible number stands for "no limit", so none is kept.
    expect((await commerce.view_cart(id, {})).cart).toMatchObject({ max_total: max_total === 900 ? 900 : null, items: [{ quantity: 1 }, { quantity: 1 }] });
  });
});

it("a new dish beside others comes with what the cart has, and how a swap goes on", async () => {
  const { id } = await newUser();
  const first = await commerce.add_to_cart(id, { dish_id: DOSA });
  expect(first.message).toBeUndefined();
  for (const mode of ["add", "set"] as const) {
    const { message, cart } = await commerce.add_to_cart(id, { dish_id: OTHER, mode });
    const [a, b] = cart!.items;
    expect(message).toBe(`Added beside what was there. The cart has: 1 x ${a.name} (${DOSA}), 1 x ${b.name} (${OTHER}). If the user wanted a swap, remove the old dish now: quantity 0.`);
    await commerce.add_to_cart(id, { dish_id: OTHER, quantity: 0 });
  }
});

it("a statement that waits too long for a lock gives up, and the usual wait does not", async () => {
  const { id } = await newUser();
  await commerce.add_to_cart(id, { dish_id: DOSA });
  const impatient = createCommerce({ db, confirmationSecret: "s", statementTimeoutMs: 300 });
  await db.transaction(async (tx) => { // another call holds the cart
    await tx.execute(sql`select 1 from carts where user_id = ${id} for update`);
    const started = Date.now();
    await expect(impatient.add_to_cart(id, { dish_id: DOSA })).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(5_000);
  });
  expect((await impatient.add_to_cart(id, { dish_id: DOSA })).cart!.items[0].quantity).toBe(2);
  const { rows } = await db.execute(sql`show statement_timeout`); // only inside the transaction
  expect(rows).toEqual([{ statement_timeout: "0" }]);
  const all = await Promise.all(Array.from({ length: 40 }, () => commerce.add_to_cart(id, { dish_id: OTHER, quantity: 0 })));
  expect(all.every((r) => r.reason === "not_in_cart")).toBe(true);
});

describe("search answers", () => {
  it("a food that the menu cannot check does not cost the rest of the request", async () => {
    const { id } = await newUser({ city: "Mumbai" });
    const plain = await commerce.search_restaurants(id, { query: "paneer biryani no peanuts" });
    // Garlic is checked by the usual recipe now (core/ingredients.ts). Celery is a food that nothing can check.
    const r = await commerce.search_restaurants(id, { query: "paneer biryani no peanuts no celery" });
    expect(r.restaurants).toEqual(plain.restaurants);
    expect(r.unchecked).toEqual(["celery"]);
    expect(r.relaxed).toEqual(["query"]); // not exact, because nobody checked the celery
    expect(r.message).toMatch(/Left out: peanut\./);
    expect(r.message).toMatch(/menu does not say.*celery.*Everything else in the request was applied/);
    expect(r.message).not.toMatch(/No exact match|filters were dropped/);
    expect(plain).not.toHaveProperty("unchecked");
    const both = await commerce.search_restaurants(id, { query: "paneer biryani no celery", max_price: 1 });
    expect(both.message).toMatch(/No exact match\. These filters were dropped: max_price/);
  });
  it("names the exclusion or filter that removed a dish, not a restaurant that happens to be closed", async () => {
    const mumbai = (await newUser({ city: "Mumbai" })).id, delhi = (await newUser({ city: "Delhi" })).id;
    const rice = await commerce.search_restaurants(mumbai, { query: "lemon rice, no peanuts" });
    expect(rice.unavailable).toEqual([{ dish: "Lemon Rice", reason: "allergen", because: "peanut", by_request: true }]);
    expect(rice.message).toContain("Lemon Rice is available but contains peanut, which this request rules out.");
    const brownie = await commerce.search_restaurants(delhi, { query: "Chocolate Brownie", veg_only: true });
    expect(brownie.unavailable).toEqual([{ dish: "Chocolate Brownie", reason: "diet", because: "veg", by_request: true }]);
    for (const r of [rice, brownie]) expect(r.message).not.toMatch(/closed/);
  });
  it("says when a comma alone made a food a wish", async () => {
    const { id } = await newUser({ city: "Mumbai" });
    expect((await commerce.search_restaurants(id, { query: "no fish, chicken" })).message).toMatch(/Taken as wanted, not as ruled out: chicken\./);
  });
  it("takes a restaurant id as a name, but only from the user's city", async () => {
    const pune = await newUser({ city: "Pune" });
    for (const restaurant_name of ["R041", "r041", " R041 "]) {
      const r = await commerce.search_restaurants(pune.id, { restaurant_name });
      expect(r.restaurant_match).toMatchObject({ id: "R041", exact: true });
      expect(r.restaurants!.map((x) => x.id)).toEqual(["R041"]);
    }
    expect((await commerce.search_restaurants(pune.id, { restaurant_name: "R001" })).restaurant_match).toMatchObject({ id: null, exact: false });
  });
  it("names no namesake that is not in the list", async () => {
    const { id } = await newUser();
    for (const query of [undefined, "fruit custard", "masala dosa", "pani puri"]) for (const limit of [1, 5]) {
      const r = await commerce.search_restaurants(id, { restaurant_name: "Dosa Junction", query, limit });
      const listed = r.restaurants!.map((x) => x.id);
      for (const [named] of (r.message ?? "").matchAll(/R\d{3}/g)) expect(listed, r.message).toContain(named);
    }
  });
  it("gives the reason why a dish cannot be ordered as data too", async () => {
    const { id } = await newUser({ diet: "veg", allergens: ["egg"], city: "Chennai" });
    const r = await commerce.search_restaurants(id, { query: "egg fried rice" });
    expect(r.unavailable).toEqual([{ dish: "Egg Fried Rice", reason: "allergen", because: "egg" }, { dish: "Egg Fried Rice", reason: "diet", because: "veg" }]);
    expect(r.message).toContain("Egg Fried Rice is available but contains egg and does not fit the veg diet.");
    expect(await commerce.search_restaurants(id, { query: "masala dosa" })).not.toHaveProperty("unavailable");
  });
  it("says from which price, or how soon, a dish is available when the limit rules it out", async () => {
    const { id } = await newUser({ diet: "nonveg", allergens: [], city: "Mumbai" });
    const all = (await commerce.search_restaurants(id, { query: "crab masala", sort: "price_low_to_high" })).restaurants!;
    const lowest = all[0].matching_dishes[0].price;
    const dear = await commerce.search_restaurants(id, { query: "crab masala", max_price: lowest - 1 });
    expect(dear.unavailable).toEqual([{ dish: "Crab Masala", reason: "too_dear", because: `₹${lowest - 1}`, lowest_price: lowest }]);
    expect(dear.message).toContain(`Crab Masala is available from ₹${lowest}, above the limit of ₹${lowest - 1}. Tell the user.`);
    const slow = await commerce.search_restaurants(id, { query: "crab masala", max_eta_minutes: 5 });
    expect(slow.unavailable).toEqual([{ dish: "Crab Masala", reason: "too_slow", because: "5 minutes", earliest_minutes: expect.any(Number) }]);
    expect(slow.message).toContain(`Crab Masala is available in ${slow.unavailable![0].earliest_minutes} minutes at the earliest, later than the limit of 5 minutes.`);
    expect(await commerce.search_restaurants(id, { query: "crab masala", max_price: lowest })).not.toHaveProperty("unavailable");
  });
  it("says how the dishes are sorted", async () => {
    const { id } = await newUser();
    expect((await commerce.search_restaurants(id, { sort: "price_low_to_high" })).message).toContain("Sorted by price from low to high.");
    expect((await commerce.search_restaurants(id, { query: "fastest delivery" })).message).toContain("Sorted by delivery time.");
    expect((await commerce.search_restaurants(id, {})).message).not.toMatch(/Sorted/);
  });
  it("claims to have left out only what is really left out", async () => {
    const { id } = await newUser();
    expect((await commerce.search_restaurants(id, { query: "no penuts and chicken" })).message).toMatch(/Left out: peanut, chicken\./);
    const unsure = await commerce.search_restaurants(id, { query: "no celery, no egg fried rice" });
    expect(unsure.message).toMatch(/Left out: egg\./);
    expect(unsure.message).toMatch(/Not clear .*rice/);
    expect(unsure.message).toMatch(/impossible to check: celery/);
  });
});

it("new coordinates under the same address text make a confirmation invalid", async () => {
  for (const move of [{ lat: 12.98, lng: 77.5946 }, { lat: 12.9716, lng: 77.6 }]) {
    const { id } = await newUser();
    await commerce.add_to_cart(id, { dish_id: DOSA });
    const { confirmation_id } = await commerce.preview_order(id, {});
    await auth.updateProfile(id, move);
    expect((await commerce.place_order(id, { confirmation_id: confirmation_id! })).reason).toBe("cart_changed");
  }
});

describe("logs", () => {
  it("name the failed query, but hold nothing that the user typed", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await auth.signUp("asha@example.com", "a long password", profileSchema.parse({ diet: "veg", allergens: ["peanut"], city: "Pune", address: "12 Rose Lane" }));
    const values = { email: "asha@example.com", passwordHash: "hash-of-asha", diet: "veg", allergens: ["peanut"], city: "Pune", address: "12 Rose Lane", lat: 1, lng: 1 } satisfies typeof users.$inferInsert;
    await db.insert(users).values(values).catch((error) => logError("Request failed", error));
    await db.execute(sql`select ${"12 Rose Lane"}::int`).catch((error) => logError("Request failed", error));
    logError("Request failed", new Error("12 Rose Lane"));
    expect(log).toHaveBeenCalledTimes(3);
    const text = JSON.stringify(log.mock.calls);
    expect(text).not.toMatch(/asha|Rose Lane|peanut|hash-of/);
    expect(JSON.stringify(log.mock.calls[0])).toMatch(/23505.*insert into users/);
    expect(text).toMatch(/22P02/);
    expect(text).toMatch(/server-rules\.test/); // where it happened
  });
});

describe("settings", () => {
  it("/mcp says that the server is not set up, and names nothing to the caller", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const store = globalThis as { twiggyServices?: unknown };
    const saved = store.twiggyServices;
    delete store.twiggyServices;
    vi.stubEnv("DATABASE_URL", "postgres://user:hunter2@db.example/x");
    vi.stubEnv("CONFIRMATION_SECRET", "");
    try {
      const { POST } = await import("../src/app/mcp/route");
      const response = await POST(new Request("http://test/mcp", { method: "POST", headers: { authorization: "Bearer twg_x" } }));
      expect(response.status).toBe(500);
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
      const text = await response.text();
      expect(JSON.parse(text)).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: expect.any(Number), message: expect.any(String) } });
      expect(text).not.toMatch(/CONFIRMATION|DATABASE|hunter2/);
      expect(JSON.stringify(log.mock.calls)).toContain("CONFIRMATION_SECRET");
      expect(JSON.stringify(log.mock.calls)).not.toContain("hunter2");
    } finally { store.twiggyServices = saved; }
  });
  it("names every missing setting at once", () => {
    expect(new MissingSettingError(["A", "B"]).message).toMatch(/A, B/);
  });
});

it("gives up on a database that does not answer", async () => {
  const net = await import("node:net");
  const silent = net.createServer(() => {}).listen(0, "127.0.0.1"); // accepts, and says nothing
  await new Promise((done) => silent.once("listening", done));
  const { db: dead, close } = createDb(`postgres://a:b@127.0.0.1:${(silent.address() as { port: number }).port}/x`); // with the settings of the real server
  const started = Date.now();
  await expect(dead.execute(sql`select 1`)).rejects.toThrow();
  expect(Date.now() - started).toBeLessThan(12_000);
  await close();
  silent.close();
});

describe("no allergies", () => {
  const parse = (allergens: unknown) => profileSchema.safeParse({ diet: "veg", city: "Pune", allergens });
  it("can be null, none or an empty list for a test user", () => {
    for (const nothing of [null, ["none"], ["None"], []]) expect(parse(nothing).data?.allergens, JSON.stringify(nothing)).toEqual([]);
    expect(parse(["none", "peanut"]).data?.allergens).toEqual(["peanut"]);
    expect(profileSchema.parse({ diet: "veg", city: "Pune", allergies: null }).allergens).toEqual([]);
  });
  it("is never read into a misspelling, a change of the profile or a signup", () => {
    for (const wrong of [["penut"], ["non"], ["nothing"], [null], "none", ["none", "penut"], [""]]) expect(parse(wrong).success, JSON.stringify(wrong)).toBe(false);
    expect(profileUpdateSchema.safeParse({ allergens: null }).success).toBe(false);
    expect(signupSchema.safeParse({ email: "a@example.com", password: "long enough", diet: "veg", city: "Pune", allergens: null }).success).toBe(false);
  });
});

describe("several judges behind one address", () => {
  const from = (ip: string) => new Request("http://test/", { method: "POST", headers: { "x-forwarded-for": ip } });
  it("can all chat for an hour, and the next hour, up to the day's limit", async () => {
    vi.stubEnv("VERCEL", "1");
    const store = globalThis as { twiggyServices?: unknown };
    const saved = store.twiggyServices;
    store.twiggyServices = { limiter: createLimiter(db, "s") };
    const set = (name: string, count: number) => db.execute(sql`update rate_limits set count = ${count} where key like ${`${name}:%`}`);
    try {
      const JUDGES = 10, TURNS = 100; // 1,000 messages in one hour
      for (let judge = 0; judge < JUDGES; judge++) for (const r of await Promise.all(Array.from({ length: TURNS }, () => limitChat(from("9.9.9.9"), `judge-${judge}`)))) expect(r).toBeNull();
      await set("chatIp", RATE_LIMITS.chatIp.max);
      const hour = await limitChat(from("9.9.9.9"), "judge-11");
      expect(hour?.status).toBe(429);
      expect((await hour!.json()).error).toMatch(/network.*this hour.*(minute|hour)/);
      expect(await limitChat(from("8.8.8.8"), "judge-11")).toBeNull(); // nobody else is stopped
      await db.execute(sql`update rate_limits set reset_at = now() where key like 'chatIp:%'`);
      expect(await limitChat(from("9.9.9.9"), "judge-12")).toBeNull();
      await set("chatIpDay", RATE_LIMITS.chatIpDay.max);
      const day = await limitChat(from("9.9.9.9"), "judge-12");
      expect((await day!.json()).error).toMatch(/network.*today.*hour/);
    } finally { store.twiggyServices = saved; }
    expect(RATE_LIMITS).toMatchObject({ chatIp: { max: 1500, minutes: 60 }, chatIpDay: { max: 5000, minutes: 1440 }, chatDay: { max: 10_000, minutes: 1440 } });
  });
});
