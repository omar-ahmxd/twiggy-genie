import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { CITY_CENTRES } from "../src/config";
import { search, type SearchRequest } from "../src/core/finder";
import type { CatalogueEntry } from "../src/core/types";
import { loadDataset } from "../src/db/dataset";

/*
 * What a user rules out must never come back, however it is worded. The checks below read the raw data file and use
 * their own word lists, so a mistake in src/core cannot hide itself.
 */
type Raw = { id: string; restaurant_id: string; name: string; veg_type: string; spice_level: number; allergens: string[] };
const raw = new Map((JSON.parse(readFileSync("data/dishes.json", "utf8")) as Raw[]).map((d) => [d.id, d]));
const places = new Map((JSON.parse(readFileSync("data/restaurants.json", "utf8")) as { id: string; name: string; cuisine: string }[]).map((r) => [r.id, r]));

let catalogue: CatalogueEntry[];
beforeAll(async () => {
  const data = await loadDataset();
  const byId = new Map(data.restaurants.map((r) => [r.id, r]));
  catalogue = data.dishes.map((dish) => ({ dish, restaurant: byId.get(dish.restaurantId)! }));
});
const find = (request: SearchRequest | string, city: keyof typeof CITY_CENTRES = "Mumbai") => {
  const r = search(catalogue, { city, diet: "nonveg", allergens: [], ...CITY_CENTRES[city] }, { limit: 20, ...(typeof request === "string" ? { query: request } : request) });
  return { ...r, dishes: r.groups.flatMap((g) => g.dishes.map((d) => raw.get(d.id)!)) };
};
const lacks = (...allergens: string[]) => (d: Raw) => !d.allergens.some((a) => allergens.includes(a));
const notNamed = (...words: string[]) => (d: Raw) => !words.some((w) => d.name.toLowerCase().includes(w));
const both = (...tests: ((d: Raw) => boolean)[]) => (d: Raw) => tests.every((t) => t(d));

/** What each word means, written down by hand. */
const FOODS: Record<string, (d: Raw) => boolean> = {
  peanuts: lacks("peanut"), dairy: lacks("dairy"), eggs: both(lacks("egg"), notNamed("egg")), gluten: lacks("gluten"), soy: lacks("soy"), prawns: both(lacks("shellfish"), notNamed("prawn")),
  nuts: lacks("peanut", "tree_nut"), cashews: lacks("tree_nut"), chicken: notNamed("chicken"), paneer: notNamed("paneer"), mutton: notNamed("mutton", "rogan"), fish: notNamed("fish"),
};
const MISSPELT: Record<string, string[]> = {
  peanuts: ["penuts", "peenuts", "peanutts", "penut", "paenuts", "peanust"], dairy: ["diary", "dairi", "dary"], eggs: ["egs", "eggz", "eggss"], gluten: ["glutin", "glutten", "gluton"],
  soy: ["soyy", "soi"], prawns: ["prwans", "prawnss", "prawnz"], nuts: ["nutz", "nutts"], cashews: ["cashew", "cashwes", "casheww"], chicken: ["chiken", "chickn", "chikcen"], paneer: ["panner", "panir"], mutton: ["muton"], fish: ["fishh"],
};
const BEFORE = ["no", "without", "minus", "avoid", "skip", "excluding", "exclude", "except", "not", "hold the", "zero", "sans", "leave out the", "leave out", "I hate", "I dislike", "I don't like", "don't want", "I can't eat", "I cannot have",
  "I can't stand", "anything but", "everything except", "anything other than", "apart from", "nothing with", "nothing containing", "free of", "free from", "never any", "keep away from", "I am allergic to", "I have an allergy to", "allergies:", "intolerant to", "alergic to", "allergc to", "withot", "avoyd", "bina"];
const AFTER = ["free", "-free", "allergy", "allergies here", "nahi chahiye", "ke bina", "not allowed", "make me sick", "mat dalna", "intolerance"];
const JOINS = [", ", " and ", " or ", " & ", ", and ", " / ", " aur "];

describe("one thing ruled out", () => {
  const all = Object.keys(FOODS);
  it.each(BEFORE)("%s ...", (cue) => {
    for (const food of all) for (const word of [food, ...MISSPELT[food]]) {
      const r = find(`${cue} ${word}`);
      expect(r.dishes.length, `${cue} ${word}`).toBeGreaterThan(0);
      for (const d of r.dishes) expect(FOODS[food](d), `${cue} ${word} -> ${d.name} ${d.allergens}`).toBe(true);
      expect(r.relaxed, `${cue} ${word}: ${r.unread}`).toEqual([]);
    }
  });
  it.each(AFTER)("... %s", (cue) => {
    for (const food of all) for (const word of [food, ...MISSPELT[food]]) {
      const query = cue.startsWith("-") ? `${word}${cue}` : `${word} ${cue}`;
      const r = find(query);
      expect(r.dishes.length, query).toBeGreaterThan(0);
      for (const d of r.dishes) expect(FOODS[food](d), `${query} -> ${d.name} ${d.allergens}`).toBe(true);
    }
  });
});

describe("lists", () => {
  const cues = ["no", "without", "avoid", "I hate", "anything but", "hold the", "allergic to", "I can't eat", "bina"];
  it.each(JOINS)("two and three foods joined by %j, with and without spelling mistakes", (join) => {
    const foods = Object.keys(FOODS);
    let checked = 0;
    for (const cue of cues) for (const [i, a] of foods.entries()) for (const [j, b] of foods.entries()) {
      if (a === b) continue;
      const c = foods[(i + j) % foods.length];
      const wrong = (food: string) => MISSPELT[food][(i * 7 + j) % MISSPELT[food].length];
      for (const list of [[a, b], [wrong(a), b], [a, wrong(b)], [a, b, c]]) {
        const query = `${cue} ${list.join(join)}`;
        // "no fish, chicken": two foods and only a comma. The second is a wish, and the answer says so. An allergen there stays out.
        const wished = join === ", " && list.length === 2 && ["chicken", "paneer", "mutton", "fish"].includes(b);
        const ruledOut = list.length === 3 ? [a, b, c] : wished ? [a] : [a, b];
        const r = find(query);
        expect(r.assumed, query).toEqual(wished ? [b] : []);
        if (a === "dairy" && b === "paneer") continue; // there is no paneer without dairy
        if (wished) for (const d of r.dishes) expect(d.name.toLowerCase(), query).toContain(b);
        for (const d of r.dishes) for (const food of ruledOut) expect(FOODS[food](d), `${query} -> ${d.name} ${d.allergens}`).toBe(true);
        expect(r.relaxed, `${query}: ${r.unread}`).toEqual([]);
        checked += r.dishes.length;
      }
    }
    expect(checked).toBeGreaterThan(10_000);
  });
  it("does not lose a dish that is asked for beside the list", () => {
    for (const [query, name, food] of [
      ["fried rice no eggs", /Fried Rice/, "eggs"], ["biryani without chicken and mutton", /Biryani/, "chicken"], ["biryani, no chicken", /Biryani/, "chicken"], ["biryani but not chicken", /Biryani/, "chicken"],
      ["no peanuts, veg thali", /Veg Thali/, "peanuts"], ["no chicken, paneer biryani", /Paneer Biryani/, "chicken"], ["no peanuts and egg fried rice", /Egg Fried Rice/, "peanuts"], ["no peanuts but biryani", /Biryani/, "peanuts"],
      ["no chicken I want paneer biryani", /Paneer Biryani/, "chicken"], ["nut free paneer tikka salad", /Paneer Tikka Salad/, "nuts"], ["anything but chicken, biryani", /Biryani/, "chicken"], ["dairy free biryani", /Biryani/, "dairy"],
    ] as const) {
      const city = catalogue.find((e) => e.restaurant.isOpen && name.test(e.dish.name) && FOODS[food](raw.get(e.dish.id)!))!.restaurant.city;
      const r = find(query, city);
      expect(r.relaxed, `${query}: ${r.unread}`).toEqual([]);
      for (const d of r.dishes) { expect(d.name, query).toMatch(name); expect(FOODS[food](d), `${query} -> ${d.name}`).toBe(true); }
    }
  });
});

describe("names that contain such a word", () => {
  it.each(["cafe", "kitchen", "place", "restaurant", "food"])("nut free %s is no restaurant", (place) => {
    for (const [free, food] of [["peanut free", "peanuts"], ["nut-free", "nuts"], ["gluten free", "gluten"]]) {
      const r = find(`${free} ${place}`);
      expect(r.restaurantMatch).toBeNull();
      expect(r.relaxed).toEqual([]);
      for (const d of r.dishes) expect(FOODS[food](d), d.name).toBe(true);
    }
  });
  const NOT_THERE = ["anything except", "not from", "no food from", "anything but", "avoid", "not", "don't want", "other than", "nothing from"];
  it.each(NOT_THERE)("%s Dosa House 41", (cue) => {
    for (const name of ["Dosa House 41", "dosa house 41", "R041"]) {
      const r = find(`${cue} ${name}`, "Pune");
      expect(r.dishes.length).toBeGreaterThan(0);
      expect(r.groups.map((g) => g.restaurant.id), `${cue} ${name}`).not.toContain("R041");
      expect(r.relaxed, `${r.unread}`).toEqual([]);
      expect(r.restaurantMatch).toBeNull();
    }
  });
  it("still finds the restaurant beside an exclusion", () => {
    for (const query of ["peanut free food from Dosa House 41", "no peanuts Dosa House 41", "Dosa House 41 without peanuts", "nothing but Dosa House 41"]) {
      const r = find(query, "Pune");
      expect(r.groups.map((g) => g.restaurant.id), query).toEqual(["R041"]);
      if (/peanut/.test(query)) for (const d of r.dishes) expect(d.allergens, query).not.toContain("peanut");
    }
  });
  it("still finds the dish that is asked for by its name", () => {
    for (const [query, name] of [["egg fried rice", /Egg Fried Rice/], ["peanut chikki", /Peanut Chikki/], ["butter chicken", /Butter Chicken/], ["prawn curry", /Prawn Curry/], ["egg biryani", /Egg Biryani/], ["fish fry", /Fish Fry/]] as const) {
      const city = catalogue.find((e) => e.restaurant.isOpen && name.test(e.dish.name))!.restaurant.city;
      const r = find(query, city);
      expect(r.relaxed).toEqual([]);
      for (const d of r.dishes) expect(d.name).toMatch(name);
    }
  });
});

describe("cuisines, spice and only", () => {
  it.each(["anything but Chinese", "any cuisine other than Chinese", "not Chinese", "no chinese and seafood", "everything except chinese"])("%s", (query) => {
    const r = find(query);
    expect(r.dishes.length).toBeGreaterThan(0);
    expect(r.relaxed).toEqual([]);
    for (const d of r.dishes) expect(places.get(d.restaurant_id)!.cuisine).not.toBe("Chinese");
  });
  it.each(["anything but spicy", "no spicy and peanuts", "nothing spicy", "not spicy, no peanuts", "I hate spicy food"])("%s", (query) => {
    const r = find(query);
    expect(r.dishes.length).toBeGreaterThan(0);
    expect(r.relaxed).toEqual([]);
    for (const d of r.dishes) { expect(d.spice_level).toBeLessThanOrEqual(2); if (/peanut/.test(query)) expect(d.allergens).not.toContain("peanut"); }
  });
  it.each(["nothing but chicken", "only chicken", "chicken only"])("%s means chicken", (query) => {
    const r = find(query);
    expect(r.dishes.length).toBeGreaterThan(0);
    for (const d of r.dishes) expect(d.name).toMatch(/Chicken/);
  });
  it.each([["celiac", "gluten"], ["I am coeliac", "gluten"], ["I have celiac disease", "gluten"], ["lactose intolerant", "dairy"], ["non dairy", "dairy"], ["dairyless", "dairy"], ["peanutfree", "peanut"], ["no pea\u200bnuts", "peanut"], ["biryani -egg", "egg"]])("%s", (query, allergen) => {
    const r = find(query);
    expect(r.dishes.length).toBeGreaterThan(0);
    expect(r.relaxed, `${r.unread}`).toEqual([]);
    for (const d of r.dishes) expect(d.allergens).not.toContain(allergen);
  });
});

describe("when the meaning is not clear", () => {
  it.each([
    ["peanuts kill me", "peanut"], ["I react badly to peanuts", "peanut"], ["my son swells up from peanuts", "peanut"], ["peanuts and I do not get along", "peanut"], ["not allergic to peanuts", "peanut"],
    ["don't forget peanuts are out", "peanut"], ["keep peanuts away", "peanut"], ["less peanuts", "peanut"], ["peanuts? no", "peanut"], ["don't avoid peanuts", "peanut"], ["eggs are a problem", "egg"], ["I loathe eggs", "egg"], ["no curry with those awful prawns", "shellfish"],
  ])("%s: leaves it out and says that it is not sure", (query, allergen) => {
    const r = find(query);
    for (const d of r.dishes) expect(d.allergens, `${query} -> ${d.name}`).not.toContain(allergen);
    expect(r.relaxed).toContain("query");
  });
  it.each([["no egg fried rice", "egg"], ["no chicken and biryani", ""], ["no butter chicken", "dairy"], ["no peanuts and spicy", "peanut"]])("%s: searches for neither half as a wish", (query, allergen) => {
    const r = find(query);
    expect(r.relaxed).toContain("query");
    expect(new Set(r.dishes.map((d) => d.name.replace(/ \(.*/, ""))).size, "looks like a search for one dish").toBeGreaterThan(3);
    if (allergen) for (const d of r.dishes) expect(d.allergens).not.toContain(allergen);
  });
  // Onion, mushroom, coconut and rice are checked by the usual recipe now. Celery and spinach the menu cannot check.
  it.each(["no celery", "masala dosa no spinach", "no celery and nuts", "without spinach", "not too expensive"])("%s: says that it cannot check everything", (query) => {
    expect(find(query).relaxed).toContain("query");
  });
  it.each(["2x masala dosa", "masala dosa x2", "2 x masala dosa", "no allergies, masala dosa", "masala dosa, no allergies", "masala dosa no preference", "masala dosa without delay", "why not masala dosa"])("%s is a plain search", (query) => {
    const r = find(query, "Bengaluru");
    expect(r.relaxed, `${r.unread}`).toEqual([]);
    for (const d of r.dishes) expect(d.name).toMatch(/Masala Dosa/);
  });
  it.each(["no allergies", "no nuts at all", "no preference", "nothing with nuts please at all"])("%s is understood completely", (query) => {
    expect(find(query).relaxed).toEqual([]);
  });
});
