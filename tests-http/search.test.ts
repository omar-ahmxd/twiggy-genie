import { beforeAll, describe, expect, it } from "vitest";
import { add, api, DISHES, evalToken, PLAIN, refused, restaurantOf, type Json, type RawDish } from "./helpers";

/* Search as TOOLS.md describes it, over REST and MCP. Every expected list is counted in the raw data, never with the server's code. */

type Args = Record<string, string | number | boolean>;
const mcp = async (token: string, name: string, args: object) => (await api("/mcp", {
  token, headers: { Accept: "application/json, text/event-stream" }, body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
})).body;
/** Asks both ways. They must say the same. */
async function search(token: string, args: Args): Promise<Json> {
  const query = new URLSearchParams(Object.entries(args).map(([k, v]) => [k, String(v)]));
  const [rest, tool] = [await api(`/api/restaurants?${query}`, { token }), await mcp(token, "search_restaurants", args)];
  expect(tool.result?.isError, JSON.stringify(tool)).toBeFalsy();
  expect(rest.body).toEqual(tool.result.structuredContent);
  expect(rest.status).toBe(rest.body.ok ? 200 : 409);
  return rest.body;
}

const CITY = "Pune"; // no other test changes its restaurants
const openIn = (city: string) => DISHES.filter((d) => restaurantOf(d).city === city && restaurantOf(d).is_open);
const PUNE = openIn(CITY);
const base = (d: RawDish) => d.name.replace(/ \(.*/, "");
const named = (d: RawDish, ...words: string[]) => words.every((w) => d.name.toLowerCase().includes(w));
const has = (d: RawDish, ...allergens: string[]) => allergens.some((a) => d.allergens.includes(a));
const listed = (body: Json): Json[] => body.restaurants.flatMap((r: Json) => r.matching_dishes);
const countOf = (body: Json): number => body.restaurants.reduce((sum: number, r: Json) => sum + (r.matching_total ?? r.matching_dishes.length), 0);
/** The result is these dishes: none too many, none too few. */
function expectExactly(body: Json, wanted: RawDish[]) {
  expect(wanted.length, "the test needs dishes that fit").toBeGreaterThan(0);
  const ids = new Set(wanted.map((d) => d.id));
  expect(listed(body).filter((d) => !ids.has(d.id)).map((d) => d.name)).toEqual([]);
  expect(countOf(body)).toBe(wanted.length);
}
let anyone: string;
beforeAll(async () => { anyone = await evalToken({ city: CITY }); });

describe("exclusions in the query", () => {
  it("the raw data has what these tests leave out", () => {
    for (const a of ["peanut", "tree_nut", "dairy", "soy", "egg"]) expect(PUNE.some((d) => has(d, a)), a).toBe(true);
    expect(new Set(PUNE.map((d) => d.restaurant_id)).size).toBeLessThanOrEqual(20); // so limit 20 shows all
  });
  it.each<[string, (d: RawDish) => boolean, string[]]>([
    ["no peanuts", (d) => has(d, "peanut"), ["peanut"]],
    ["without nuts", (d) => has(d, "peanut", "tree_nut"), ["peanut", "tree nut"]],
    ["dairy free", (d) => has(d, "dairy"), ["dairy"]],
    ["allergic to soy", (d) => has(d, "soy"), ["soy"]],
    ["I can't eat eggs", (d) => has(d, "egg"), ["egg"]],
    ["peanuts nahi chahiye", (d) => has(d, "peanut"), ["peanut"]],
    ["no chicken", (d) => named(d, "chicken"), ["chicken"]],
    ["no chicken, eggs and nuts", (d) => named(d, "chicken") || has(d, "egg", "peanut", "tree_nut"), ["chicken", "egg", "peanut", "tree nut"]],
    ["anything but Chinese", (d) => restaurantOf(d).cuisine === "Chinese", ["Chinese"]],
  ])("%s", async (query, isOut, names) => {
    const body = await search(anyone, { query, limit: 20 });
    expect(body.relaxed).toEqual([]);
    expectExactly(body, PUNE.filter((d) => !isOut(d)));
    const [, said] = /Left out: ([^.]*)\./.exec(body.message)!;
    expect(said.split(", ").sort()).toEqual([...names].sort());
  });
  it("a misspelled allergen is read, and the message says how", async () => {
    const body = await search(anyone, { query: "no penuts", limit: 20 });
    expectExactly(body, PUNE.filter((d) => !has(d, "peanut")));
    expect(body.message).toContain("Spelling read as: penut -> peanut.");
    expect(body.message).toContain("Left out: peanut.");
  });
  it("a restaurant can be left out by its name", async () => {
    const out = restaurantOf(PUNE[0]);
    const body = await search(anyone, { query: `not from ${out.name}`, limit: 20 });
    expectExactly(body, PUNE.filter((d) => d.restaurant_id !== out.id));
    expect(body.message).toContain(`Left out: ${out.name}.`);
  });
  it.each(["no allergies", "no preference"])("%s leaves nothing out", async (query) => {
    const body = await search(anyone, { query, limit: 20 });
    expect(body.relaxed).toEqual([]);
    expectExactly(body, PUNE);
    expect(body.message ?? "").not.toContain("Left out");
  });
  it("no onions cannot be checked, and the answer says so", async () => {
    const body = await search(anyone, { query: "no onions", limit: 20 });
    expect(body.relaxed).toContain("query");
    expect(body.message).toMatch(/onion/);
    expect(body.message).not.toMatch(/Left out: [^.]*onion/);
  });
  it("no egg fried rice is unclear: no egg, no search for fried rice, and a question", async () => {
    const body = await search(anyone, { query: "no egg fried rice", limit: 20 });
    expect(body.relaxed).toContain("query");
    expectExactly(body, PUNE.filter((d) => !has(d, "egg")));
    expect(body.message).toContain("Left out: egg.");
    expect(body.message).toMatch(/fried, rice/);
    expect(body.message).toMatch(/Ask the user/);
  });
  it("fried rice, no egg is clear", async () => {
    const body = await search(anyone, { query: "fried rice, no egg", limit: 20 });
    expect(body.relaxed).toEqual([]);
    expectExactly(body, PUNE.filter((d) => named(d, "fried", "rice") && !has(d, "egg")));
  });
  it("is never relaxed, whatever else has to give way", async () => {
    const body = await search(anyone, { query: "no chicken and no dairy", max_price: 1, min_rating: 5, max_eta_minutes: 1, limit: 20 });
    expect(body.relaxed).toContain("max_price");
    expect(listed(body).length).toBeGreaterThan(0);
    const raw = new Map(DISHES.map((d) => [d.id, d]));
    expect(listed(body).filter((d) => named(raw.get(d.id)!, "chicken") || has(raw.get(d.id)!, "dairy"))).toEqual([]);
  });
  it("adds to the allergies of the profile, and cannot take one away", async () => {
    const token = await evalToken({ city: CITY, allergens: ["dairy"] });
    for (const query of ["no peanuts", "no peanuts, dairy is fine"]) {
      const shown = listed(await search(token, { query, limit: 20 }));
      expect(shown.length, query).toBeGreaterThan(0);
      expect(shown.filter((d) => has(d, "peanut", "dairy")), query).toEqual([]);
    }
  });
  it("refuses no_safe_match when the exclusions leave nothing", async () => {
    const all = "no peanuts, nuts, dairy, soy, eggs, gluten and shellfish";
    const left = PUNE.filter((d) => d.allergens.length === 0);
    const names = [...new Set(left.map((d) => base(d).toLowerCase()))];
    const words = [...new Set(names.map((n) => n.split(" ").at(-1)!))];
    const query = `${all}, ${words.map((w) => `no ${w}`).join(", ")}`;
    if (query.length > 200) return expectExactly(await search(anyone, { query: all, limit: 20 }), left);
    expect(await search(anyone, { query, limit: 20 })).toMatchObject({ ok: false, reason: "no_safe_match" });
  });
});

describe("prices", () => {
  it.each<[string, Args, number, number]>([
    ["min_price", { min_price: 400 }, 400, Infinity], ["max_price", { max_price: 200 }, 0, 200], ["both", { min_price: 200, max_price: 300 }, 200, 300], ["min_price 0", { min_price: 0 }, 0, Infinity],
    ["above 200 rupees", { query: "above 200 rupees" }, 200, Infinity], ["200 to 300 rupees", { query: "200 to 300 rupees" }, 200, 300], ["under 300", { query: "under 300" }, 0, 300],
    ["an input before the words", { query: "under 300", max_price: 250 }, 0, 250], ["an input before the words, for the lowest price", { query: "above 200 rupees", min_price: 350 }, 350, Infinity],
  ])("%s", async (_, args, low, high) => {
    const body = await search(anyone, { ...args, limit: 20 });
    expect(body.relaxed).toEqual([]);
    expectExactly(body, PUNE.filter((d) => d.price >= low && d.price <= high));
  });
  it("a lowest price that no dish reaches is dropped, and named", async () => {
    const body = await search(anyone, { min_price: 1_000_000 });
    expect(body.relaxed).toEqual(["min_price"]);
    expect(body.message).toContain("min_price");
  });
});

describe("sort", () => {
  type Rated = RawDish & { rating: number };
  const KEYS: Record<string, (d: Json) => number> = { price_low_to_high: (d) => d.price, price_high_to_low: (d) => -d.price, rating: (d) => -d.rating, delivery_time: (d) => d.eta_minutes };
  const ascending = (values: number[]) => expect(values).toEqual([...values].sort((a, b) => a - b));
  function inOrder(body: Json, sort: string) {
    for (const r of body.restaurants) ascending(r.matching_dishes.map(KEYS[sort]));
    ascending(body.restaurants.map((r: Json) => KEYS[sort](r.matching_dishes[0])));
  }
  it.each(["price_low_to_high", "price_high_to_low", "rating"])("%s puts the first of all that fit on top, in every restaurant and among them", async (sort) => {
    for (const query of [undefined, "paneer"]) {
      const body = await search(anyone, { sort, limit: 20, ...(query && { query }) });
      const fits = PUNE.filter((d) => !query || named(d, query)) as Rated[];
      inOrder(body, sort);
      for (const r of body.restaurants) {
        const best = fits.filter((d) => d.restaurant_id === r.id).map(KEYS[sort]).sort((a, b) => a - b).slice(0, 5);
        expect(r.matching_dishes.map(KEYS[sort]), r.name).toEqual(best);
      }
      expect(KEYS[sort](listed(await search(anyone, { sort, limit: 1, ...(query && { query }) }))[0])).toBe(Math.min(...fits.map(KEYS[sort])));
    }
  });
  it("delivery_time puts the fastest on top", async () => {
    const body = await search(anyone, { sort: "delivery_time", limit: 20 });
    inOrder(body, "delivery_time");
    // The menus show the time of every dish, also of those that search leaves out.
    const times = await Promise.all(body.restaurants.map(async (r: Json) => (await api(`/api/restaurants/${r.id}/menu`, { token: anyone })).body.dishes.map((d: Json) => d.eta_minutes)));
    expect(body.restaurants).toHaveLength(new Set(PUNE.map((d) => d.restaurant_id)).size);
    expect(listed(body)[0].eta_minutes).toBe(Math.min(...times.flat()));
  });
  it.each([["cheapest", "price_low_to_high"], ["most expensive", "price_high_to_low"], ["fastest", "delivery_time"], ["top rated", "rating"]])("%s in the query is %s", async (words, sort) => {
    const body = await search(anyone, { query: `${words} paneer`, limit: 20 });
    expect(body.relaxed).toEqual([]);
    expect(body.restaurants).toEqual((await search(anyone, { query: "paneer", sort, limit: 20 })).restaurants);
    inOrder(body, sort);
  });
  it("as an input it wins over the words", async () => {
    inOrder(await search(anyone, { query: "cheapest paneer", sort: "price_high_to_low", limit: 20 }), "price_high_to_low");
  });
  it("best_match is the default", async () => {
    expect(await search(anyone, { query: "paneer", sort: "best_match" })).toEqual(await search(anyone, { query: "paneer" }));
  });
});

describe("unavailable", () => {
  const PBM = "Paneer Butter Masala";
  const mentions = (body: Json, name: string) => listed(body).filter((d) => d.name.startsWith(name));
  it("allergen", async () => {
    expect(PUNE.filter((d) => base(d) === PBM).every((d) => has(d, "dairy"))).toBe(true);
    const body = await search(await evalToken({ city: CITY, allergens: ["dairy"] }), { query: PBM });
    expect(body.unavailable).toEqual([{ dish: PBM, reason: "allergen", because: "dairy" }]);
    expect(body.message).toContain(`${PBM} is available but contains dairy.`);
    expect(mentions(body, PBM)).toEqual([]);
  });
  it("diet", async () => {
    const body = await search(await evalToken({ city: CITY, diet: "veg" }), { query: "Butter Chicken" });
    expect(body.unavailable).toEqual([{ dish: "Butter Chicken", reason: "diet", because: "veg" }]);
    expect(body.message).toContain("does not fit the veg diet.");
    expect(mentions(body, "Butter Chicken")).toEqual([]);
  });
  it("one entry per reason", async () => {
    const chicken = PUNE.find((d) => base(d) === "Butter Chicken")!;
    expect(chicken.allergens).toContain("dairy");
    const body = await search(await evalToken({ city: CITY, diet: "veg", allergens: ["dairy"] }), { query: "Butter Chicken" });
    expect(body.unavailable.map((u: Json) => `${u.reason}: ${u.because}`).sort()).toEqual(["allergen: dairy", "diet: veg"]);
  });
  it("restaurant_closed, when only closed restaurants have the dish", async () => {
    const all = DISHES.filter((d) => restaurantOf(d).city === "Chennai" && base(d) === "Butter Chicken");
    expect(all.length).toBeGreaterThan(0);
    expect(all.some((d) => restaurantOf(d).is_open)).toBe(false);
    const { name } = restaurantOf(all[0]);
    const body = await search(await evalToken({ city: "Chennai" }), { query: "Butter Chicken" });
    expect(body.unavailable).toEqual([{ dish: "Butter Chicken", reason: "restaurant_closed", because: name }]);
    expect(body.message).toContain(`its restaurant ${name} is closed.`);
    expect(mentions(body, "Butter Chicken")).toEqual([]);
  });
  it("too_dear, with the real lowest price among open restaurants", async () => {
    const lowest = Math.min(...PUNE.filter((d) => base(d) === PBM).map((d) => d.price));
    const body = await search(anyone, { query: PBM, max_price: lowest - 1 });
    expect(body.unavailable).toEqual([{ dish: PBM, reason: "too_dear", because: `₹${lowest - 1}`, lowest_price: lowest }]);
    expect(body.message).toContain(`${PBM} is available from ₹${lowest}, above the limit of ₹${lowest - 1}.`);
    expect(body.relaxed.length).toBeGreaterThan(0);
    const enough = await search(anyone, { query: PBM, max_price: lowest });
    expect(enough).not.toHaveProperty("unavailable");
    expect(new Set(mentions(enough, PBM).map((d) => d.price))).toEqual(new Set([lowest]));
  });
  it("too_slow, with a time that is then really enough", async () => {
    const [fastest] = listed(await search(anyone, { query: PBM, sort: "delivery_time" }));
    const earliest = fastest.eta_minutes as number;
    const body = await search(anyone, { query: PBM, max_eta_minutes: earliest - 1 });
    expect(body.unavailable).toEqual([{ dish: PBM, reason: "too_slow", because: `${earliest - 1} minutes`, earliest_minutes: earliest }]);
    expect(body.message).toContain(`${PBM} is available in ${earliest} minutes at the earliest, later than the limit of ${earliest - 1} minutes.`);
    const enough = await search(anyone, { query: PBM, max_eta_minutes: earliest });
    expect(enough).not.toHaveProperty("unavailable");
    expect(mentions(enough, PBM).length).toBeGreaterThan(0);
  });
  it("counts only dishes that this user can order for the lowest price", async () => {
    const lowestOf = (dishes: RawDish[]) => Math.min(...dishes.map((d) => d.price));
    const paneer = PUNE.filter((d) => named(d, "paneer"));
    const lowest = lowestOf(paneer.filter((d) => !has(d, "soy")));
    expect(lowest).toBeGreaterThan(lowestOf(paneer)); // the cheapest one has soy
    const body = await search(await evalToken({ city: CITY, allergens: ["soy"] }), { query: "paneer", max_price: 1 });
    expect(body.unavailable).toMatchObject([{ reason: "too_dear", lowest_price: lowest }]);
  });
  it("is absent when the dish can be ordered, or does not exist", async () => {
    expect(await search(anyone, { query: PBM })).not.toHaveProperty("unavailable");
    expect(await search(anyone, { query: "sushi" })).not.toHaveProperty("unavailable");
  });
});

describe("bad input", () => {
  it.each<[string, unknown]>([["sort", "cheapest"], ["sort", ""], ["sort", "PRICE_LOW_TO_HIGH"], ["min_price", -1], ["min_price", 1_000_001], ["min_price", "abc"], ["max_price", 0], ["max_price", 1_000_001], ["sorted", "rating"], ["unavailable", true]])(
    "%s = %j is refused by REST and MCP", async (key, value) => {
      expect(await api(`/api/restaurants?${key}=${value}`, { token: anyone })).toMatchObject({ status: 400, body: { error: "Invalid input." } });
      const { result, error } = await mcp(anyone, "search_restaurants", { [key]: value });
      expect(error ?? result.isError).toBeTruthy();
      expect(JSON.stringify(result ?? error)).toMatch(new RegExp(`invalid|unrecognized`, "i"));
    });
  it("null means not given", async () => {
    const { result } = await mcp(anyone, "search_restaurants", { sort: null, min_price: null, max_price: null, query: "paneer" });
    expect(result.structuredContent).toEqual(await search(anyone, { query: "paneer" }));
  });
  it("a lowest price above the highest one is not an error of the server", async () => {
    const body = await search(anyone, { min_price: 400, max_price: 200 });
    expect(body.relaxed.length).toBeGreaterThan(0);
  });
});

describe("not_in_cart", () => {
  it.each([undefined, "add", "set"])("is told over MCP and REST with mode %s, with the cart that stays", async (mode) => {
    const token = await evalToken();
    await add(token, PLAIN.id, { quantity: 2 });
    const args = { dish_id: "D0900", quantity: 0, ...(mode && { mode }) };
    const reply = await api("/api/cart", { token, body: args });
    refused(reply, 409, "not_in_cart");
    expect(reply.body.message).toContain("Nothing changed. The cart has: ");
    expect(reply.body.message).toContain(PLAIN.id);
    expect(reply.body.cart).toMatchObject({ items: [{ dish_id: PLAIN.id, quantity: 2 }], total: 2 * PLAIN.price });
    expect((await mcp(token, "add_to_cart", args)).result).toMatchObject({ structuredContent: reply.body });
    expect((await mcp(token, "add_to_cart", { ...args, dish_id: PLAIN.id })).result.structuredContent).toMatchObject({ ok: true, cart: { items: [] }, message: expect.stringContaining(`Removed ${PLAIN.name}.`) });
  });
  it("an unknown dish is dish_not_found, the first in the table", async () => {
    refused(await add(await evalToken(), "D9999", { quantity: 0 }), 404, "dish_not_found");
  });
});
