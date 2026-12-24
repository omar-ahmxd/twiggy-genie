import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { profileSchema } from "../src/auth/profile";
import { createAuth, type Auth } from "../src/auth/service";
import { createCommerce, type Commerce } from "../src/commerce/service";
import { CITY_CENTRES } from "../src/config";
import { search } from "../src/core/finder";
import { loadDataset } from "../src/db/dataset";
import { testDb } from "./helpers/db";

/* "What has peanuts?" must find every dish that lists peanut. The expected sets come from data/*.json, without src/core. */
type City = keyof typeof CITY_CENTRES;
type Raw = { id: string; name: string; restaurant_id: string; veg_type: string; price: number; allergens: string[] };
const read = <T>(file: string) => JSON.parse(readFileSync(`data/${file}.json`, "utf8")) as T[];
const places = new Map(read<{ id: string; city: City; is_open: boolean }>("restaurants").map((r) => [r.id, r]));
const DISHES = read<Raw>("dishes");
const open = (city: City) => DISHES.filter((d) => places.get(d.restaurant_id)!.city === city && places.get(d.restaurant_id)!.is_open);
const CITIES = Object.keys(CITY_CENTRES) as City[];
const WORDS: [string, string[], string[]][] = [
  ["peanut", ["peanut"], ["peanuts", "dishes containing peanuts", "which dishes have peanuts", "moongfali", "moongfali wali dish", "groundnuts", "मूंगफली"]],
  ["tree_nut", ["tree_nut"], ["tree nuts", "dishes with tree nuts"]], ["nuts", ["peanut", "tree_nut"], ["nuts", "what has nuts in it", "do you have anything with nuts"]],
  ["dairy", ["dairy"], ["dairy", "dairy dishes", "what contains milk", "doodh", "lactose", "दूध"]], ["gluten", ["gluten"], ["gluten", "wheat", "dishes containing gluten", "ग्लूटेन"]],
  ["soy", ["soy"], ["soy", "soya", "which dishes contain soy", "सोया"]], ["egg", ["egg"], ["eggs", "dishes with egg", "anda", "अंडा"]], ["shellfish", ["shellfish"], ["shellfish", "shellfish dishes", "show me shellfish"]],
];

let drop: () => Promise<void>, auth: Auth, commerce: Commerce;
beforeAll(async () => {
  const made = await testDb();
  drop = made.drop;
  auth = createAuth(made.db);
  commerce = createCommerce({ db: made.db, confirmationSecret: "s" });
});
afterAll(() => drop());
async function ask(city: City, query: string, profile: { diet?: string; allergens?: string[] } = {}) {
  const { user } = await auth.createEvalUser(profileSchema.parse({ diet: "nonveg", allergens: [], city, ...profile }));
  const r = await commerce.search_restaurants(user.id, { query, limit: 20 });
  const dishes = (r.restaurants ?? []).flatMap((x) => x.matching_dishes);
  return { ...r, dishes, count: (r.restaurants ?? []).reduce((n, x) => n + (x.matching_total ?? x.matching_dishes.length), 0) };
}

describe.each(CITIES)("in %s", (city) => {
  it.each(WORDS)("%s finds every dish that lists it, and says how many there are", async (_, allergens, queries) => {
    const listing = open(city).filter((d) => d.allergens.some((a) => allergens.includes(a)));
    for (const query of queries) {
      const r = await ask(city, query);
      if (listing.length === 0) { expect(r.message, query).toMatch(new RegExp(`No dish at an open restaurant in ${city} lists ${allergens[0]}`)); continue; }
      expect(r.relaxed, query).toEqual([]);
      expect(r.count, query).toBe(listing.length);
      for (const d of r.dishes) expect(d.allergens.some((a) => allergens.includes(a)), `${query} -> ${d.name}`).toBe(true);
      expect(r.listed_allergens, query).toEqual(allergens.map((allergen) => {
        const n = listing.filter((d) => d.allergens.includes(allergen)).length;
        return { allergen, dishes: n, for_user: n };
      }));
      expect(r.message, query).toMatch(/list/);
      expect(r.message, query).not.toMatch(/No exact match|Not on the menu|Left out/);
    }
  });
  it.each(WORDS)("%s in the profile still wins", async (_, allergens, [query]) => {
    const listing = open(city).filter((d) => d.allergens.some((a) => allergens.includes(a)));
    const r = await ask(city, query, { allergens });
    expect(r.dishes.filter((d) => d.allergens.some((a) => allergens.includes(a)))).toEqual([]);
    if (listing.length === 0) return;
    for (const allergen of allergens) {
      const n = listing.filter((d) => d.allergens.includes(allergen)).length;
      expect(r.listed_allergens).toContainEqual({ allergen, dishes: n, for_user: 0 });
      if (n > 0) expect(r.message).toContain(`${n} ${n === 1 ? "dish" : "dishes"} at open restaurants in ${city} list${n === 1 ? "s" : ""} ${allergen.replace("_", " ")}, and none of them is safe for this user.`);
    }
    expect(r.unavailable!.length).toBeGreaterThan(0);
    for (const u of r.unavailable!) { expect(u.reason).toBe("allergen"); expect(allergens).toContain(u.because.split(", ")[0]); }
  });
  it("a diet rules dishes out too, and the count still tells that they exist", async () => {
    const n = open(city).filter((d) => d.allergens.includes("shellfish")).length;
    const r = await ask(city, "shellfish", { diet: "veg" });
    for (const d of r.dishes) expect(d.veg_type).toBe("veg");
    expect(r.listed_allergens).toEqual([{ allergen: "shellfish", dishes: n, for_user: 0 }]);
  });
  it("an exclusion is still an exclusion", async () => {
    for (const [name, allergens, [query]] of WORDS) {
      const r = await ask(city, `no ${query}`);
      expect(r.count, name).toBe(open(city).filter((d) => !d.allergens.some((a) => allergens.includes(a))).length);
      expect(r).not.toHaveProperty("listed_allergens");
    }
  });
});

it("a dish whose name has the word comes first", async () => {
  for (const [query, word] of [["egg", "Egg"], ["peanut", "Peanut"]]) for (const city of CITIES) {
    const named = open(city).filter((d) => d.name.includes(word)).length;
    const r = await ask(city, query);
    if (named > 0) expect(r.dishes[0].name, city).toContain(word);
    for (const x of r.restaurants!) { const flags = x.matching_dishes.map((d) => d.name.includes(word)); expect(flags).toEqual([...flags].sort((a, b) => Number(b) - Number(a))); }
  }
  for (const [city, query, name] of [["Hyderabad", "egg biryani", "Egg Biryani"], ["Mumbai", "egg fried rice", "Egg Fried Rice"], ["Delhi", "peanut chikki", "Peanut Chikki"]] as const) {
    // The words together name a dish, so a biryani that only lists egg is no match, also not if the real one is too dear.
    const all = open(city).filter((d) => d.name.startsWith(name));
    const r = await ask(city, query);
    expect(r.count, query).toBe(all.length);
    expect(r.relaxed, query).toEqual([]);
    for (const d of r.dishes) expect(d.name).toContain(name);
    expect(r).not.toHaveProperty("listed_allergens");
    const cheapest = Math.min(...all.map((d) => d.price));
    const cheap = await ask(city, `${query} under ${cheapest - 1}`);
    expect(cheap.relaxed!.length, query).toBeGreaterThan(0);
    expect(cheap.message, query).toContain(String(cheapest));
  }
});
it("a food that is only one kind of an allergen is found by the allergen, but never called an exact match", async () => {
  for (const query of ["cashews", "dishes with almonds", "kaju"]) {
    const r = await ask("Mumbai", query);
    expect(r.relaxed, query).toEqual(["query"]);
    expect(r.dishes.length).toBeGreaterThan(0);
    for (const d of r.dishes) expect(d.allergens, query).toContain("tree_nut");
    expect(r.message).toMatch(/list tree nut/);
  }
  for (const d of (await ask("Mumbai", "prawns")).dishes) expect(d.name).toMatch(/Prawn/);
});
it("the count of safe dishes is about the profile, not about the rest of the request", async () => {
  const listing = open("Mumbai").filter((d) => d.allergens.includes("peanut"));
  const r = await ask("Mumbai", "peanuts, no gluten");
  expect(r.count).toBe(listing.filter((d) => !d.allergens.includes("gluten")).length);
  expect(r.count).toBeLessThan(listing.length);
  expect(r.listed_allergens).toEqual([{ allergen: "peanut", dishes: listing.length, for_user: listing.length }]);
  const veg = await ask("Mumbai", "peanuts", { diet: "veg" });
  const fits = listing.filter((d) => d.veg_type === "veg").length;
  expect(veg.count).toBe(fits);
  expect(veg.listed_allergens).toEqual([{ allergen: "peanut", dishes: listing.length, for_user: fits }]);
});

it("a name comes first even if another dish is closer in every other way", async () => {
  const data = await loadDataset();
  const dish = data.dishes.find((d) => d.name === "Egg Biryani")!, place = data.restaurants.find((r) => r.city === "Mumbai" && r.cuisine === "Biryani")!;
  const row = (id: string, name: string, cuisine: typeof place.cuisine, rating: number, isOpen = true) =>
    ({ dish: { ...dish, id: `D900${id}`, name, rating, allergens: ["egg" as const] }, restaurant: { ...place, id: `R90${id}`, cuisine, isOpen } });
  const rows = [row("1", "Egg Biryani", "Biryani", 4, false), row("2", "Veg Biryani", "Biryani", 5), row("3", "Egg Fried Rice", "Chinese", 1)];
  const r = search(rows, { city: "Mumbai", diet: "nonveg", allergens: [], ...CITY_CENTRES.Mumbai }, { query: "eggs" });
  expect(r.groups.flatMap((g) => g.dishes.map((d) => d.name))).toEqual(["Egg Fried Rice", "Veg Biryani"]);
});
