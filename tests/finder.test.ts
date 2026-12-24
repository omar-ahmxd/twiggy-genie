import { beforeAll, describe, expect, it } from "vitest";
import { CITY_CENTRES } from "../src/config";
import { interpret, matchRestaurant, search, substitutes, type FinderUser, type SearchRequest } from "../src/core/finder";
import type { CatalogueEntry, Dish, User } from "../src/core/types";
import { loadDataset } from "../src/db/dataset";

let catalogue: CatalogueEntry[];
beforeAll(async () => {
  const data = await loadDataset();
  const byId = new Map(data.restaurants.map((r) => [r.id, r]));
  catalogue = data.dishes.map((dish) => ({ dish, restaurant: byId.get(dish.restaurantId)! }));
});
const user = (city: User["city"], diet: User["diet"] = "nonveg", allergens: User["allergens"] = []): FinderUser =>
  ({ city, diet, allergens, ...CITY_CENTRES[city] });
const find = (u: FinderUser, request: SearchRequest) => search(catalogue, u, { limit: 20, ...request });
const found = (r: ReturnType<typeof find>) => r.groups.flatMap((g) => g.dishes);

describe("search", () => {
  it("returns only exact matches when they exist", () => {
    const r = find(user("Mumbai"), { query: "chicken biryani", maxPrice: 300 });
    expect(r.relaxed).toEqual([]);
    expect(found(r).length).toBeGreaterThan(0);
    for (const d of found(r)) { expect(d.name).toMatch(/Chicken Biryani/); expect(d.price).toBeLessThanOrEqual(300); }
  });
  it.each(["Delhi", "Pune"] as const)("admits that %s has no chicken biryani and offers another chicken dish", (city) => {
    const r = find(user(city), { query: "chicken biryani" });
    expect(r.relaxed).toEqual(["query"]);
    expect(found(r)[0].name).toMatch(/Chicken/);
  });
  it("offers another fried rice for an egg allergy", () => {
    const r = find(user("Chennai", "nonveg", ["egg"]), { query: "egg fried rice" });
    expect(r.relaxed).toEqual(["query"]);
    expect(found(r)[0].name).toMatch(/Schezwan Fried Rice/);
  });
  it.each(["Hyderabad", "Pune", "Chennai", "Bengaluru", "Mumbai"] as const)("never offers soy to a soy-allergic user in %s", (city) => {
    const r = find(user(city, "veg", ["soy"]), { cuisine: "Chinese" });
    expect(r.relaxed).toEqual(["cuisine"]);
    for (const d of found(r)) expect(d.allergens).not.toContain("soy");
  });
  it("exceeds a price limit by the smallest amount when nothing fits", () => {
    const u = user("Hyderabad", "veg", ["tree_nut"]);
    const r = find(u, { cuisine: "Desserts", maxPrice: 150 });
    expect(r.relaxed).toContain("max_price");
    const cheapest = Math.min(...catalogue.filter((e) => e.restaurant.city === "Hyderabad" && e.restaurant.isOpen &&
      e.dish.vegType === "veg" && !e.dish.allergens.includes("tree_nut")).map((e) => e.dish.price));
    expect(found(r)[0].price).toBe(cheapest);
  });
  it("reads cuisine, spice and negations out of a sloppy query", () => {
    const r = find(user("Bengaluru", "veg"), { query: "spicy chinese food no peanuts" });
    expect(r.relaxed).toEqual([]);
    expect(r.groups.every((g) => g.restaurant.cuisine === "Chinese")).toBe(true);
    expect(found(r).every((d) => d.spiceLevel >= 3)).toBe(true);
  });
});

describe("reading a query", () => {
  const anyone = user("Mumbai"); // has biryani and seafood
  const without = (...allergens: string[]) => (d: Dish) => !d.allergens.some((a) => allergens.includes(a));
  const named = (pattern: RegExp) => (d: Dish) => pattern.test(d.name);
  const veg = (d: Dish) => d.vegType === "veg";
  /** Every dish found passes `test`, and the same search without the query would have broken it. */
  const expectOnly = (query: string, test: (d: Dish) => boolean) => {
    const r = find(anyone, { query });
    expect(found(r).length).toBeGreaterThan(0);
    for (const d of found(r)) expect(test(d), `${query} -> ${d.name} ${d.allergens} spice ${d.spiceLevel} ₹${d.price}`).toBe(true);
    expect(catalogue.some((e) => e.restaurant.city === "Mumbai" && e.restaurant.isOpen && !test(e.dish))).toBe(true);
    return r;
  };

  it.each([
    ["no peanuts", ["peanut"]], ["something without dairy", ["dairy"]], ["peanut-free", ["peanut"]], ["gluten free food", ["gluten"]],
    ["no nuts", ["peanut", "tree_nut"]], ["no tree nuts", ["tree_nut"]], ["no dairy, gluten or eggs please", ["dairy", "gluten", "egg"]],
    ["nut and dairy free", ["peanut", "tree_nut", "dairy"]], ["I am allergic to soy and shellfish", ["soy", "shellfish"]],
    ["I have a peanut allergy", ["peanut"]], ["don't want any prawns", ["shellfish"]], ["eggless", ["egg"]],
    ["moongfali nahi chahiye", ["peanut"]], ["doodh ke bina", ["dairy"]], ["bina moongfali", ["peanut"]], ["moongfali se allergy hai", ["peanut"]], ["not containing milk", ["dairy"]],
  ])("treats %o as a hard filter", (query, allergens) => {
    expect(expectOnly(query, without(...allergens)).relaxed).toEqual([]);
  });
  it.each([
    "no", "not", "non", "without", "avoid", "avoiding", "except", "excluding", "exclude", "excludes", "minus", "skip", "never", "dont want", "doesnt have", "cant have", "cannot have", "isnt", "nothing with", "bina",
  ])("reads %o as an exclusion", (word) => {
    expect(interpret({ query: `chaat ${word} peanuts` })).toMatchObject({ avoidAllergens: ["peanut"], dishWords: ["chaat"] });
  });
  it.each(["chaat minus peanuts", "chaat free of peanuts", "chaat free from peanuts"])("returns no peanut dish for %o", (query) => {
    expectOnly(query, without("peanut"));
  });
  it("never relaxes a negated allergen, even when nothing else fits", () => {
    const r = expectOnly("chilli paneer no soy", without("soy")); // every Chinese dish has soy
    expect(r.relaxed).toContain("query");
  });
  it("keeps the dish that follows a negation", () => {
    expect(interpret({ query: "no peanuts and egg fried rice" })).toMatchObject({ avoidAllergens: ["peanut"], dishWords: ["egg", "fried", "rice"] });
    expect(interpret({ query: "no chicken, paneer biryani" })).toMatchObject({ avoidWords: ["chicken"], dishWords: ["paneer", "biryani"] });
  });
  it("excludes other unwanted things", () => {
    expect(expectOnly("biryani no chicken", (d) => /Biryani/.test(d.name) && !/Chicken/.test(d.name)).relaxed).toEqual([]);
    expectOnly("biryani no chiken or mutton", (d) => /Biryani/.test(d.name) && !/Chicken|Mutton/.test(d.name));
    expectOnly("no meat", (d) => d.vegType !== "nonveg");
    expect(find(anyone, { query: "not chinese" }).groups.every((g) => g.restaurant.cuisine !== "Chinese")).toBe(true);
  });
  it("admits when it cannot check an exclusion", () => {
    // Celery is in no recipe of the table and in no dish name: nothing can check it. (Onion can be checked now.)
    const r = find(anyone, { query: "masala dosa no celery" });
    expect(r).toMatchObject({ relaxed: ["query"], unchecked: ["celery"], onlyUnchecked: true });
    expect(r.leftOut).not.toContain("celery");
  });
  it.each(["less spicy", "not too spicy", "non-spicy", "not spicy", "mild", "no spice", "kam teekha", "spicy nahi"])("reads %o as at most 2", (query) => {
    expect(interpret({ query })).toMatchObject({ maxSpice: 2, dishWords: [] });
    expect(interpret({ query }).minSpice).toBeUndefined();
    expectOnly(query, (d) => d.spiceLevel <= 2);
  });
  it.each(["vegetarian", "veg food", "pure veg dinner", "I am vegetarian"])("reads %o as veg only", (query) => {
    expect(expectOnly(query, veg).relaxed).toEqual([]);
  });
  it.each([["Veg Thali", /^Veg Thali/], ["Veg Manchurian", /^Veg Manchurian/], ["veg hakka noodles", /^Veg Hakka Noodles/]])("finds the dish %s", (query, name) => {
    expect(expectOnly(query, named(name)).relaxed).toEqual([]);
  });
  it("reads jain and nonveg", () => {
    expectOnly("jain food", (d) => d.jainFriendly && veg(d));
    for (const query of ["nonveg", "non-veg food", "non vegetarian"]) expectOnly(query, (d) => d.vegType === "nonveg");
    const refused = find(user("Mumbai", "veg"), { query: "nonveg" });
    expect(refused.relaxed).toEqual(["query"]);
    expect(found(refused).every(veg)).toBe(true);
  });
  it.each([
    ["under 300", { maxPrice: 300 }], ["below ₹1,000", { maxPrice: 1000 }], ["not more than rs 250", { maxPrice: 250 }], ["300 ke andar", { maxPrice: 300 }],
    ["in 30 minutes", { maxEtaMinutes: 30 }], ["within half an hour", { maxEtaMinutes: 30 }], ["under 45 mins", { maxEtaMinutes: 45 }],
    ["under 300 in 30 minutes", { maxPrice: 300, maxEtaMinutes: 30 }],
  ])("reads the limits in %o", (query, limits) => {
    const { maxPrice, maxEtaMinutes, dishWords } = interpret({ query });
    expect({ maxPrice, maxEtaMinutes, dishWords }).toEqual({ maxPrice: undefined, maxEtaMinutes: undefined, dishWords: [], ...limits });
  });
  it("lets arguments win over limits in the text", () => {
    expect(interpret({ query: "biryani under 300 in 30 minutes", maxPrice: 200, maxEtaMinutes: 20 })).toMatchObject({ maxPrice: 200, maxEtaMinutes: 20 });
  });
  it.each([
    ["chicken biryani for two", "chicken biryani"], ["order 10 paneer biryanis for the office", "paneer biryani"], ["biryani for 4 people", "biryani"],
    ["dosa restaurant near me", "dosa"], ["2 plates idli sambar", "idli sambar"], ["get me a light lunch", ""], ["something nice", ""],
  ])("keeps only the dish of %o", (query, dish) => {
    expect(interpret({ query }).dishWords.join(" ")).toBe(dish);
  });
  it("reads intent 1 completely", () => {
    const r = find(user("Bengaluru", "veg"), { query: "order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian" });
    expect(r.relaxed).toEqual([]);
    for (const d of found(r)) { expect(d.spiceLevel).toBeGreaterThanOrEqual(3); expect(d.price).toBeLessThanOrEqual(300); expect(d.allergens).not.toContain("peanut"); }
  });
  it.each([
    ["biriyani", /Biryani/], ["briyani", /Biryani/], ["panner biriyani", /^Paneer Biryani/], ["dosai", /Dosa/], ["noodle", /Noodles/], ["noodles", /Noodles/],
    ["idly", /Idli/], ["panipuri", /Pani Puri/], ["gulab jamoon", /Gulab Jamun/], ["chiken kathi rol", /Chicken Kathi Roll/], ["medu wada", /Medu Vada/],
  ])("understands the spelling %s", (query, name) => {
    const city = catalogue.find((e) => name.test(e.dish.name) && e.restaurant.isOpen)!.restaurant.city;
    const r = find(user(city), { query });
    expect(r.relaxed).toEqual([]);
    for (const d of found(r)) expect(d.name).toMatch(name);
    expect(r.restaurantMatch).toBeNull();
  });
  it.each(["pizza", "burger", "chai", "mustard", "sushi", "kadhi"])("does not twist %s into a dish we have", (query) => {
    expect(find(anyone, { query }).relaxed).toEqual(["query"]);
    expect(find(anyone, { query }).corrected).toEqual([]);
  });
  it.each(["कुछ अच्छा खिलाओ", "???", "42", "饺子"])("says that it could not use %o", (query) => {
    expect(find(anyone, { query }).relaxed).toEqual(["query"]);
  });
  it("reports a second cuisine instead of dropping it in silence", () => {
    expect(find(anyone, { query: "chinese or south indian" })).toMatchObject({ relaxed: ["query"], unread: ["south indian"] });
  });
  it("reads common dish words in Hindi script", () => {
    const r = find(user("Mumbai"), { query: "पनीर बिरयानी" });
    expect(r.relaxed).toEqual([]);
    for (const d of found(r)) expect(d.name).toMatch(/Paneer Biryani/);
  });
});

describe("restaurant names", () => {
  const inCity = (city: string) => [...new Map(catalogue.filter((e) => e.restaurant.city === city).map((e) => [e.restaurant.id, e.restaurant])).values()];
  it("maps every real open name to itself", () => {
    for (const city of Object.keys(CITY_CENTRES)) for (const r of inCity(city).filter((x) => x.isOpen)) {
      expect(matchRestaurant(r.name.toLowerCase(), inCity(city))).toMatchObject({ exact: true, restaurant: { id: r.id } });
    }
  });
  it.each([{ restaurantName: "Spice House 7" }, { query: "Spice House 7" }])("lets the number decide in intent 6, from %o", (request) => {
    const r = find(user("Bengaluru", "nonveg", ["peanut"]), request);
    expect(r.restaurantMatch).toMatchObject({ requested: "Spice House 7", exact: false, restaurant: { id: "R007" } });
    expect(r.groups.map((g) => g.restaurant.id)).toEqual(["R007"]);
    expect(r.relaxed).toEqual([]);
    for (const d of found(r)) expect(d.allergens).not.toContain("peanut");
  });
  it("says that a named restaurant is closed and picks an open one", () => {
    const m = find(user("Bengaluru"), { restaurantName: "Spice Junction 13" }).restaurantMatch;
    expect(m).toMatchObject({ exact: false, requestedIsClosed: true, restaurant: { isOpen: true } });
  });
  it("falls back to the closest name when the number is not in this city", () => {
    expect(matchRestaurant("Spice Kitchen 64", inCity("Bengaluru"))).toMatchObject({ exact: false, restaurant: { id: "R079" } }); // R064 is in Hyderabad
  });
  it("does not open a closed restaurant because of its number", () => {
    expect(matchRestaurant("Spice House 13", inCity("Bengaluru"))).toMatchObject({ exact: false, requestedIsClosed: true, restaurant: { isOpen: true } });
  });
  it.each(["Sweet Corner 85", "order from sweet corner 85 please"])("does not read a dessert into %s", (query) => {
    const r = find(user("Bengaluru"), { query });
    expect(r.restaurantMatch).toMatchObject({ exact: true, restaurant: { id: "R085" } });
    expect(r.groups.map((g) => g.restaurant.id)).toEqual(["R085"]);
    expect(r.relaxed).toEqual([]);
  });
  it("finds a dish at a named restaurant in one query", () => {
    const r = find(user("Bengaluru"), { query: "masala dosa from Sweet Corner 85 under 500" });
    expect(r.groups.map((g) => g.restaurant.id)).toEqual(["R085"]);
    expect(r.relaxed).toEqual([]);
    for (const d of found(r)) expect(d.name).toMatch(/Masala Dosa/);
  });
  it("does not take a quantity for a restaurant number", () => {
    const r = find(user("Hyderabad"), { query: "10 paneer biryanis" }); // R010 is in Hyderabad
    expect(r.restaurantMatch).toBeNull();
    for (const d of found(r)) expect(d.name).toMatch(/Paneer Biryani/);
    expect(find(user("Hyderabad"), { query: "10 pizzas" }).restaurantMatch).toBeNull();
  });
  it("treats a name without its number as that restaurant, if only one has it", () => {
    for (const city of Object.keys(CITY_CENTRES)) {
      const all = inCity(city);
      const bare = (name: string) => name.replace(/ \d+$/, "");
      for (const r of all) {
        const twins = all.filter((x) => bare(x.name) === bare(r.name));
        const m = matchRestaurant(bare(r.name), all);
        if (twins.length === 1) expect(m, r.name).toMatchObject(r.isOpen ? { exact: true, restaurant: { id: r.id }, closedName: null } : { exact: false, requestedIsClosed: true, closedName: r.name });
        else expect(twins.map((x) => x.id), r.name).toContain(m.restaurant!.id);
      }
    }
  });
  it("does not invent a match", () => {
    const r = find(user("Bengaluru"), { restaurantName: "Pizza Hut" });
    expect(r.restaurantMatch?.restaurant).toBeNull();
    expect(r.relaxed).toContain("restaurant_name");
  });
  it("does not mistake an unavailable dish for a restaurant", () => {
    expect(find(user("Delhi"), { query: "chicken biryani" }).restaurantMatch).toBeNull();
  });
});

describe("substitutes", () => {
  it("offers three differently named safe dishes from the same restaurant", () => {
    const original = catalogue.find((e) => e.dish.id === "D0002")!; // Chettinad Chicken, R001
    const list = substitutes(catalogue, user("Bengaluru", "veg"), original);
    expect(new Set(list.map((e) => e.dish.name.replace(/ \(.*/, ""))).size).toBe(3);
    for (const e of list) { expect(e.restaurant.id).toBe("R001"); expect(e.dish.vegType).toBe("veg"); }
  });
  it("respects a spice limit for 'something less spicy'", () => {
    const original = catalogue.find((e) => e.dish.id === "D0001")!;
    const list = substitutes(catalogue, user("Bengaluru", "veg"), original, { maxSpice: original.dish.spiceLevel - 1 });
    expect(list.length).toBeGreaterThan(0);
    for (const e of list) expect(e.dish.spiceLevel).toBeLessThan(original.dish.spiceLevel);
  });
});
