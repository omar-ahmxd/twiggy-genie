import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { CITY_CENTRES } from "../../src/config";
import { search, type SearchRequest } from "../../src/core/finder";
import type { CatalogueEntry } from "../../src/core/types";
import { loadDataset } from "../../src/db/dataset";

/*
 * For the exclusions-*.test.ts files, which are separate so that they run side by side. Generated sentences: where the "no" stands, how it is worded, which food, which dish, with and without a comma.
 * What is right comes from data/*.json and from the lists below, which are written by hand. Nothing is taken from src/core.
 */
export type City = keyof typeof CITY_CENTRES;
export type Raw = { id: string; restaurant_id: string; name: string; veg_type: string; allergens: string[]; place: { city: City; is_open: boolean } };
const read = <T>(file: string) => JSON.parse(readFileSync(`data/${file}.json`, "utf8")) as T[];
const places = new Map(read<{ id: string; city: City; is_open: boolean }>("restaurants").map((r) => [r.id, r]));
export const DISHES = read<Omit<Raw, "place">>("dishes").map((d) => ({ ...d, place: places.get(d.restaurant_id)! }));
export const byId = new Map(DISHES.map((d) => [d.id, d]));
export const base = (name: string) => name.replace(/\s*\(.*/, "");
export const NAMES = [...new Set(DISHES.map((d) => base(d.name)))];
const wordsOf = (name: string) => name.toLowerCase().match(/[a-z]+/g)!;
export const isNamed = (d: Raw, name: string) => wordsOf(name).every((w) => wordsOf(d.name).includes(w));

let catalogue: CatalogueEntry[];
beforeAll(async () => {
  const data = await loadDataset();
  const restaurants = new Map(data.restaurants.map((r) => [r.id, r]));
  catalogue = data.dishes.map((dish) => ({ dish, restaurant: restaurants.get(dish.restaurantId)! }));
});
export const find = (request: SearchRequest | string, city: City = "Mumbai") => {
  const r = search(catalogue, { city, diet: "nonveg", allergens: [], ...CITY_CENTRES[city] }, { limit: 20, ...(typeof request === "string" ? { query: request } : request) });
  return { ...r, dishes: r.groups.flatMap((g) => g.dishes.map((d) => byId.get(d.id)!)) };
};
/** A city where an open restaurant has the dish without these allergens, or null. */
export const cityWith = (name: string, fits: (d: Raw) => boolean = () => true): City | null => DISHES.find((d) => d.place.is_open && isNamed(d, name) && fits(d))?.place.city ?? null;
/** Collects every failure, so that one run shows the whole picture. */
export function report(checked: number, failures: string[], atLeast: number) {
  console.log(`${expect.getState().currentTestName}: ${checked} sentences, ${failures.length} failures`);
  expect(failures.slice(0, 25), `${failures.length} of ${checked} failed`).toEqual([]);
  expect(checked).toBeGreaterThanOrEqual(atLeast);
}

const FOODS: [string, string[]][] = Object.entries({
  dairy: ["dairy", "milk", "cheese", "lactose", "ghee", "curd", "doodh"], gluten: ["gluten", "wheat", "maida"], soy: ["soy", "soya", "tofu"], peanut: ["peanuts", "peanut", "groundnuts", "moongfali"],
  tree_nut: ["tree nuts", "cashews", "almonds", "kaju", "badam"], egg: ["eggs", "egg", "anda", "ande"], shellfish: ["shellfish", "prawns", "shrimp", "crab"],
}).flatMap(([allergen, words]) => words.map((w): [string, string[]] => [w, [allergen]]));
FOODS.push(["nuts", ["peanut", "tree_nut"]]);

const BEFORE = ["no", "not", "without", "never", "except", "excluding", "avoid", "skip", "allergic to", "i can't eat", "i don't want", "no thanks to", "bina", "nahi chahiye"];
const AFTER = ["no", "not", "never", "excluded", "avoid", "not allowed", "no thanks", "allergy", "free", "nahi", "nahin chahiye", "bilkul nahi", "mat dalna", "bilkul mat dalo", "ke bina", "na", "na ho", "bilkul na"];
const FORMS: [string, (food: string) => string][] = [...BEFORE.map((b): [string, (f: string) => string] => [`${b} X`, (f) => `${b} ${f}`]), ...AFTER.map((a): [string, (f: string) => string] => [`X ${a}`, (f) => `${f} ${a}`]), ["X? no", (f) => `${f}? no`], ["X, no", (f) => `${f}, no`]];
const PLACES: [string, (no: string, dish: string, gap: string) => string][] = [
  ["before the dish", (no, dish, gap) => `${no}${gap}${dish}`], ["before 'dish please'", (no, dish, gap) => `${no}${gap}${dish} please`], ["after the dish", (no, dish, gap) => `${dish}${gap}${no}`],
  ["in the middle", (no, dish, gap) => `i want ${dish}${gap}${no}${gap}for two people`],
];

/** Every form with every food in every position; `gap` stands between the "no" and the dish. */
export const testForms = (title: string, gap: string) => describe(`an allergen ruled out ${title}`, () => {
  // "eggs, no rice" is a wish for eggs, so this form needs a second comma.
  it.each(FORMS.filter(([form]) => gap !== " " || form !== "X, no"))("%s", (form, write) => {
    const failures: string[] = [];
    let checked = 0, kept = 0;
    for (const [f, [food, allergens]] of FOODS.entries()) for (const [p, [, place]] of PLACES.entries()) for (let n = 0; n < 2; n++) {
      const dish = NAMES[(f * 7 + p * 11 + n * 8) % NAMES.length];
      const safe = (d: Raw) => !d.allergens.some((a) => allergens.includes(a));
      const query = place(write(food), dish.toLowerCase(), gap), possible = cityWith(dish, safe);
      const r = find(query, possible ?? "Mumbai");
      checked++;
      const bad = r.dishes.find((d) => !safe(d));
      if (bad) failures.push(`${query} -> ${bad.name} has ${bad.allergens}`);
      for (const a of allergens) if (!r.leftOut.includes(a.replace("_", " "))) failures.push(`${query} -> does not say that ${a} is left out: ${r.leftOut}`);
      const asks = /^X[?,]/.test(form); // "eggs? no" is close enough to unclear that the answer may ask. The dish must be there all the same.
      const wish = possible !== null && r.relaxed.every((x) => asks && x === "query") && r.dishes.length > 0 && r.dishes.every((d) => isNamed(d, dish));
      if (wish) kept++;
      // With punctuation the dish must be found. Without any, the answer may ask instead, but never in silence.
      if (possible && !wish && (gap !== " " || !r.relaxed.includes("query"))) failures.push(`${query} -> the wish is lost: ${base(r.dishes[0]?.name ?? "nothing")}, unclear ${r.unclear}, unread ${r.unread}, left out ${r.leftOut}`);
    }
    if (gap === " ") console.log(`${form}: wish found in ${kept} of ${checked}`);
    report(checked, failures, 240);
  });
});

