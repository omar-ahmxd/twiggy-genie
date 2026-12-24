import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { profileSchema } from "../src/auth/profile";
import { createAuth, type Auth } from "../src/auth/service";
import { createCommerce, type Commerce } from "../src/commerce/service";
import { CITY_CENTRES } from "../src/config";
import { search } from "../src/core/finder";
import { loadDataset } from "../src/db/dataset";
import { testDb } from "./helpers/db";

/* Why a dish is not on offer. The true reason is worked out here from data/*.json, without src/core. */
type City = keyof typeof CITY_CENTRES;
type Place = { id: string; name: string; city: City; is_open: boolean };
type Raw = { name: string; restaurant_id: string; veg_type: string; jain_friendly: boolean; allergens: string[]; price: number };
const read = <T>(file: string) => JSON.parse(readFileSync(`data/${file}.json`, "utf8")) as T[];
const places = new Map(read<Place>("restaurants").map((r) => [r.id, r]));
const dishes = read<Raw>("dishes").map((d) => ({ ...d, place: places.get(d.restaurant_id)! }));
type Dish = (typeof dishes)[number];
const base = (name: string) => name.replace(/\s*\(.*/, "");
const NAMES = [...new Set(dishes.map((d) => base(d.name)))];
const wordsOf = (name: string) => name.toLowerCase().match(/[a-z]+/g)!;
const eats = (diet: string, d: Dish) => diet === "nonveg" || (diet === "eggetarian" ? d.veg_type !== "nonveg" : d.veg_type === "veg" && (diet === "veg" || d.jain_friendly));

let drop: () => Promise<void>, auth: Auth, commerce: Commerce;
beforeAll(async () => {
  const made = await testDb();
  drop = made.drop;
  auth = createAuth(made.db);
  commerce = createCommerce({ db: made.db, confirmationSecret: "s" });
});
afterAll(() => drop());

type Who = { diet: "veg" | "jain" | "eggetarian" | "nonveg"; allergens: string[] };
const PROFILES: Who[] = [{ diet: "nonveg", allergens: [] }, { diet: "nonveg", allergens: ["egg"] }, { diet: "nonveg", allergens: ["dairy", "peanut"] }, { diet: "veg", allergens: [] }, { diet: "jain", allergens: ["gluten"] }, { diet: "eggetarian", allergens: ["tree_nut", "soy"] }];
type Ask = { text: string; veg_only?: boolean; allergens: string[]; diet?: string; other?: string };
const ASKS: Ask[] = [
  { text: "", allergens: [] }, { text: ", no peanuts", allergens: ["peanut"] }, { text: ", no eggs and dairy", allergens: ["egg", "dairy"] }, { text: "", veg_only: true, allergens: [], diet: "veg" },
  { text: ", no gluten", veg_only: true, allergens: ["gluten"], diet: "veg" }, { text: ", no meat", allergens: [], diet: "eggetarian" }, { text: ", no chicken", allergens: [], other: "chicken" },
];
const LIMITS: { max_price?: number; max_eta_minutes?: number }[] = [{}, { max_price: 1 }, { max_eta_minutes: 1 }, { max_price: 1, max_eta_minutes: 1 }];

const cases = (Object.keys(CITY_CENTRES) as City[]).flatMap((city) => PROFILES.map((who) => ({ city, who })));
it.each(cases)("the reason is the true one for every dish, request and limit: $city, $who.diet, $who.allergens", async ({ city, who }) => {
  const failures: string[] = [], seen: Record<string, number> = {};
  let checked = 0;
  const { user } = await auth.createEvalUser(profileSchema.parse({ ...who, city }));
  for (const ask of ASKS) for (const name of NAMES) {
    const copies = dishes.filter((d) => d.place.city === city && wordsOf(name).every((w) => wordsOf(d.name).includes(w)));
    if (copies.length === 0) continue;
    const why = (d: Dish) => [
      ...d.allergens.filter((a) => who.allergens.includes(a) || ask.allergens.includes(a)).map((a) => `allergen ${a}`), ...(eats(who.diet, d) ? [] : [`diet ${who.diet}`]),
      ...(ask.diet && !eats(ask.diet, d) ? [`diet ${ask.diet}`] : []), ...(ask.other && wordsOf(d.name).includes(ask.other) ? [`other ${ask.other}`] : []),
    ];
    const offered = copies.filter((d) => d.place.is_open && why(d).length === 0);
    for (const limit of offered.length > 0 ? LIMITS : LIMITS.slice(0, 2)) {
      const r = await commerce.search_restaurants(user.id, { query: name + ask.text, ...(ask.veg_only && { veg_only: true }), ...limit });
      const told = r.unavailable ?? [], label = `${JSON.stringify(who)} ${name}${ask.text} ${ask.veg_only ?? ""} ${JSON.stringify(limit)}`;
      checked++;
      for (const t of told) seen[t.reason] = (seen[t.reason] ?? 0) + 1;
      if (offered.length > 0) {
        const wanted = [...(limit.max_price ? ["too_dear"] : []), ...(limit.max_eta_minutes ? ["too_slow"] : [])];
        if (told.map((t) => t.reason).join() !== wanted.join()) failures.push(`${label}: ${JSON.stringify(told)} instead of ${wanted}`);
        continue;
      }
      const onlyOther = copies.every((d) => why(d).some((x) => x.startsWith("other")));
      if (told.length === 0 && !onlyOther) failures.push(`${label}: no reason`);
      if (onlyOther && !/the request rules out chicken/.test(r.message ?? "")) failures.push(`${label}: ${r.message}`);
      for (const dish of new Set(told.map((t) => t.dish))) {
        const own = copies.filter((d) => base(d.name) === dish), open = own.filter((d) => d.place.is_open);
        const said = told.filter((t) => t.dish === dish).flatMap((t) => (t.reason === "restaurant_closed" ? [`closed ${t.because}`] : t.because.split(", ").map((b) => `${t.reason} ${b}`))).sort().join();
        const right = (open.length > 0 ? open : own).map((d) => [...new Set([...why(d).filter((x) => !x.startsWith("other")), ...(d.place.is_open ? [] : [`closed ${d.place.name}`])])].sort().join());
        if (!right.includes(said)) failures.push(`${label}: ${dish} "${said}", but the data says "${right[0]}"`);
        if (/is closed/.test(r.message ?? "") && copies.some((d) => d.place.is_open)) { if (!told.some((t) => t.reason === "restaurant_closed")) failures.push(`${label}: ${r.message}`); }
      }
    }
  }
  console.log(`${city} ${who.diet} ${who.allergens}: ${checked} searches, reasons given: ${JSON.stringify(seen)}, ${failures.length} failures`);
  expect(failures.slice(0, 12), `${failures.length} of ${checked}`).toEqual([]);
  expect(checked).toBeGreaterThan(200);
});

it("an allergen outranks a closed restaurant that has the dish without it", async () => {
  const { db, drop: end } = await testDb();
  try {
    const { sql } = await import("drizzle-orm");
    const own = createCommerce({ db, confirmationSecret: "s" });
    const { user } = await createAuth(db).createEvalUser(profileSchema.parse({ diet: "nonveg", allergens: ["dairy"], city: "Mumbai" }));
    // One closed restaurant cooks it without dairy, all open ones with it.
    await db.execute(sql`update dishes set name = 'Paneer Biryani', allergens = '{}' where id in (select d.id from dishes d join restaurants r on r.id = d.restaurant_id where r.city = 'Mumbai' order by r.id, d.id limit 1)`);
    await db.execute(sql`update restaurants set is_open = id <> (select min(id) from restaurants where city = 'Mumbai') where city = 'Mumbai'`);
    const r = await own.search_restaurants(user.id, { query: "paneer biryani" });
    expect(r.unavailable).toEqual([{ dish: "Paneer Biryani", reason: "allergen", because: "dairy" }]);
    expect(r.message).not.toMatch(/closed/);
  } finally { await end(); }
});

it("the open restaurant gives the reason in whatever order the rows come, also if it has more against it", async () => {
  const data = await loadDataset();
  const dish = data.dishes.find((d) => d.name === "Paneer Biryani")!, place = data.restaurants.find((r) => r.city === "Mumbai")!;
  const closed = { dish: { ...dish, id: "D9001", allergens: [] }, restaurant: { ...place, id: "R901", isOpen: false } };
  const open = { dish: { ...dish, id: "D9002", jainFriendly: false, allergens: ["dairy" as const] }, restaurant: { ...place, id: "R902", isOpen: true } };
  for (const rows of [[closed, open], [open, closed]]) for (const diet of ["veg", "jain"] as const) {
    const r = search(rows, { city: "Mumbai", diet, allergens: ["dairy"], ...CITY_CENTRES.Mumbai }, { query: "paneer biryani" });
    expect(r.blocked.map((b) => b.restaurant.id)).toEqual(["R902"]);
    expect(r.blocked[0].reasons[0].reason).toBe("allergen");
  }
});
