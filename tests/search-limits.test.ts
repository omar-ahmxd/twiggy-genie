import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { CITY_CENTRES } from "../src/config";
import { search, type SearchRequest } from "../src/core/finder";
import type { CatalogueEntry } from "../src/core/types";
import { loadDataset } from "../src/db/dataset";

/* Sorting, limits and names. What is right is worked out here from the raw files, without src/core. */
type Raw = { id: string; restaurant_id: string; name: string; veg_type: string; jain_friendly: boolean; allergens: string[]; price: number; prep_minutes: number; rating: number };
type Place = { id: string; name: string; city: keyof typeof CITY_CENTRES; lat: number; lng: number; is_open: boolean };
const read = <T>(file: string) => JSON.parse(readFileSync(`data/${file}.json`, "utf8")) as T[];
const places = new Map(read<Place>("restaurants").map((r) => [r.id, r]));
const dishes = read<Raw>("dishes").map((d) => ({ ...d, place: places.get(d.restaurant_id)! }));
const byId = new Map(dishes.map((d) => [d.id, d]));
type Dish = (typeof dishes)[number];

type Who = { diet: "veg" | "jain" | "eggetarian" | "nonveg"; allergens: ("peanut" | "dairy" | "gluten" | "egg" | "soy" | "tree_nut" | "shellfish")[]; city: keyof typeof CITY_CENTRES };
const WHO: Who[] = [
  { diet: "nonveg", allergens: [], city: "Mumbai" }, { diet: "veg", allergens: ["peanut"], city: "Bengaluru" }, { diet: "jain", allergens: [], city: "Delhi" },
  { diet: "eggetarian", allergens: ["dairy", "gluten"], city: "Chennai" }, { diet: "nonveg", allergens: ["shellfish", "egg"], city: "Pune" }, { diet: "veg", allergens: [], city: "Hyderabad" },
];
const eats = ({ diet, allergens }: Who, d: Dish) => !d.allergens.some((a) => (allergens as string[]).includes(a))
  && (diet === "nonveg" || (diet === "eggetarian" ? d.veg_type !== "nonveg" : d.veg_type === "veg" && !d.allergens.includes("egg") && (diet === "veg" || d.jain_friendly)));
const forWho = (who: Who) => dishes.filter((d) => d.place.city === who.city && d.place.is_open && eats(who, d));

let catalogue: CatalogueEntry[];
beforeAll(async () => {
  const data = await loadDataset();
  const restaurants = new Map(data.restaurants.map((r) => [r.id, r]));
  catalogue = data.dishes.map((dish) => ({ dish, restaurant: restaurants.get(dish.restaurantId)! }));
});
const find = (who: Who, request: SearchRequest | string) => {
  const r = search(catalogue, { ...who, ...CITY_CENTRES[who.city] }, typeof request === "string" ? { query: request } : request);
  return { ...r, dishes: r.groups.flatMap((g) => g.dishes.map((d) => byId.get(d.id)!)), first: r.groups[0] && byId.get(r.groups[0].dishes[0].id)! };
};
const prices = (list: Dish[]) => list.map((d) => d.price);

/** Delivery time as written in ARCHITECTURE.md: cooking time, then the road at 25 km/h. */
function minutes(d: Dish, who: Who) {
  const rad = Math.PI / 180, c = CITY_CENTRES[who.city];
  const h = Math.sin(((d.place.lat - c.lat) * rad) / 2) ** 2 + Math.cos(c.lat * rad) * Math.cos(d.place.lat * rad) * Math.sin(((d.place.lng - c.lng) * rad) / 2) ** 2;
  return Math.ceil(d.prep_minutes + (2 * 6371 * Math.asin(Math.sqrt(h)) / 25) * 60);
}

describe("sort", () => {
  const named = (word: string) => (d: Dish) => d.name.toLowerCase().includes(word);
  const FILTERS: [SearchRequest, (d: Dish) => boolean][] = [
    [{}, () => true], [{ query: "paneer" }, named("paneer")], [{ query: "biryani" }, named("biryani")], [{ query: "dosa" }, named("dosa")], [{ minPrice: 300 }, (d) => d.price >= 300],
    [{ maxPrice: 250 }, (d) => d.price <= 250], [{ minRating: 4.5 }, (d) => d.rating >= 4.5],
  ];
  const cases = WHO.flatMap((who) => FILTERS.map(([request, fits]) => ({ who, request, pool: forWho(who).filter(fits) }))).filter((c) => c.pool.length > 0);
  it("has enough cases", () => expect(cases.length).toBeGreaterThan(35));

  it.each(cases)("puts the right dish first: $who.diet $who.city $request", ({ who, request, pool }) => {
    for (const limit of [1, 5]) {
      const by = (sort: SearchRequest["sort"]) => { const r = find(who, { ...request, sort, limit }); expect(r.relaxed).toEqual([]); return r; };
      const low = by("price_low_to_high"), high = by("price_high_to_low");
      expect(low.first.price).toBe(Math.min(...prices(pool)));
      expect(high.first.price).toBe(Math.max(...prices(pool)));
      expect(by("rating").first.rating).toBe(Math.max(...pool.map((d) => d.rating)));
      expect(minutes(by("delivery_time").first, who)).toBe(Math.min(...pool.map((d) => minutes(d, who))));
      // Each restaurant lists its dishes in order, and the restaurants follow the order of their first dish.
      for (const g of low.groups) {
        const here = prices(pool.filter((d) => d.restaurant_id === g.restaurant.id)).sort((a, b) => a - b);
        expect(g.dishes.map((d) => d.price)).toEqual(here.slice(0, g.dishes.length));
      }
      const heads = low.groups.map((g) => g.dishes[0].price);
      expect(heads).toEqual([...heads].sort((a, b) => a - b));
    }
  });

  it("changes nothing if it is best_match", () => {
    for (const who of WHO) for (const [request] of FILTERS) expect(find(who, { ...request, sort: "best_match" })).toEqual(find(who, request));
  });

  it.each<[string, SearchRequest["sort"]]>([
    ["cheapest dish", "price_low_to_high"], ["what is the cheapest paneer", "price_low_to_high"], ["lowest price biryani", "price_low_to_high"], ["sabse sasta khana", "price_low_to_high"],
    ["most expensive dish", "price_high_to_low"], ["costliest biryani", "price_high_to_low"], ["fastest delivery", "delivery_time"], ["quickest paneer", "delivery_time"],
    ["highest rated biryani", "rating"], ["top rated dish", "rating"],
  ])("is read from the text too: %s", (query, sort) => {
    const plain = /paneer|biryani/.exec(query)?.[0];
    for (const who of WHO.slice(0, 2)) {
      const r = find(who, query);
      const explicit = find(who, { ...(plain && { query: plain }), sort }); // not every city has every dish
      expect(r.unread).toEqual([]);
      expect(r.relaxed).toEqual(explicit.relaxed);
      expect(r.groups).toEqual(explicit.groups);
    }
  });
  it("prefers the argument to the text", () => expect(find(WHO[0], { query: "cheapest dish", sort: "price_high_to_low" }).first.price).toBe(Math.max(...prices(forWho(WHO[0])))));
});

describe("min_price", () => {
  it.each<[SearchRequest | string, number, number]>([
    [{ minPrice: 350 }, 350, Infinity], ["above 350 rupees", 350, Infinity], ["something over ₹350", 350, Infinity], ["at least 350 rs", 350, Infinity], ["between 200 and 300 rupees", 200, 300],
    ["200 to 300 rupees", 200, 300], ["200-300 rs", 200, 300], [{ query: "above 100 rupees", minPrice: 350 }, 350, Infinity],
  ])("keeps cheaper dishes out: %j", (request, low, high) => {
    const r = find(WHO[0], request);
    expect(r.relaxed).toEqual([]);
    expect(r.dishes.length).toBeGreaterThan(0);
    for (const d of r.dishes) { expect(d.price).toBeGreaterThanOrEqual(low); expect(d.price).toBeLessThanOrEqual(high); }
  });
  it.each(["I don't want anything over 350 rupees", "nothing spicy above 350", "not between 200 and 300 rupees"])("does not turn the opposite into a lowest price: %s", (query) => {
    const r = find(WHO[0], query);
    expect(r.relaxed).toEqual(["query"]);
    expect(r.unread.length).toBeGreaterThan(0);
  });
  it.each<[string, number, number]>([["not over 350 rupees", 0, 350], ["from 350 rupees", 350, Infinity], ["starting at rs 350", 350, Infinity], ["no less than 350 rupees", 350, Infinity], ["no peanuts above 350 rupees", 350, Infinity]])("reads %s", (query, low, high) => {
    const r = find(WHO[0], query);
    expect(r.relaxed).toEqual([]);
    for (const d of r.dishes) { expect(d.price).toBeGreaterThanOrEqual(low); expect(d.price).toBeLessThanOrEqual(high); }
  });
  it("says so if nothing costs that much", () => expect(find(WHO[0], { minPrice: 5000 }).relaxed).toEqual(["min_price"]));
  it.each(["biryani for more than 2 people", "at least 4 stars"])("is not read out of: %s", (query) => {
    const r = find(WHO[0], query);
    expect(r.relaxed).toEqual(["query"]);
    expect(r.unread.length).toBeGreaterThan(0);
  });
});

describe("a dish that exists, but not within the limits", () => {
  const NAMES = [...new Set(dishes.map((d) => d.name.replace(/\s*\(.*/, "")))];
  const isIt = (d: Dish, name: string) => name.toLowerCase().split(" ").every((w) => d.name.toLowerCase().split(/[^a-z]+/).includes(w));

  it("gets its lowest price", () => {
    let checked = 0;
    for (const who of WHO) for (const name of NAMES) for (const maxPrice of [150, 300]) {
      const own = prices(forWho(who).filter((d) => isIt(d, name)));
      const { overLimit } = find(who, { query: name, maxPrice });
      const expected = own.length > 0 && Math.min(...own) > maxPrice ? [Math.min(...own)] : [];
      expect(overLimit.map((o) => o.lowestPrice), `${name} ${who.city} ${maxPrice}`).toEqual(expected);
      for (const o of overLimit) { expect(o.reason).toBe("too_dear"); expect(o.name.toLowerCase()).toContain(name.toLowerCase()); }
      checked += expected.length;
    }
    expect(checked).toBeGreaterThan(50);
  });
  it("gets its shortest delivery time", () => {
    let checked = 0;
    for (const who of WHO) for (const name of NAMES) for (const maxEtaMinutes of [15, 30]) {
      const own = forWho(who).filter((d) => isIt(d, name)).map((d) => minutes(d, who));
      const { overLimit } = find(who, { query: name, maxEtaMinutes });
      const expected = own.length > 0 && Math.min(...own) > maxEtaMinutes ? [Math.min(...own)] : [];
      expect(overLimit.map((o) => o.earliestMinutes), `${name} ${who.city} ${maxEtaMinutes}`).toEqual(expected);
      checked += expected.length;
    }
    expect(checked).toBeGreaterThan(100);
  });
  it("counts both limits together", () => {
    let both = 0;
    for (const who of WHO) for (const name of NAMES) {
      const own = forWho(who).filter((d) => isIt(d, name)).map((d) => ({ price: d.price, eta: minutes(d, who) }));
      for (const maxPrice of [200, 300]) for (const maxEtaMinutes of [30, 45]) {
        const found = find(who, { query: name, maxPrice, maxEtaMinutes }).overLimit;
        const inTime = own.filter((d) => d.eta <= maxEtaMinutes), inPrice = own.filter((d) => d.price <= maxPrice);
        if (own.length === 0 || inTime.some((d) => d.price <= maxPrice)) { expect(found).toEqual([]); continue; }
        const price = Math.min(...(inTime.length > 0 ? inTime : own).map((d) => d.price)), eta = Math.min(...(inPrice.length > 0 ? inPrice : own).map((d) => d.eta));
        expect(found.map((o) => o.lowestPrice ?? null).filter(Boolean), `${name} ${who.city} ${maxPrice} ${maxEtaMinutes}`).toEqual(price > maxPrice ? [price] : []);
        expect(found.map((o) => o.earliestMinutes ?? null).filter(Boolean)).toEqual(eta > maxEtaMinutes ? [eta] : []);
        if (found.length === 2) both++;
      }
    }
    expect(both).toBeGreaterThan(5);
  });
  it("looks only in the restaurant that was named", () => {
    const who = WHO[0];
    let checked = 0;
    for (const d of forWho(who).slice(0, 80)) {
      const here = prices(forWho(who).filter((x) => x.restaurant_id === d.restaurant_id && isIt(x, d.name.replace(/\s*\(.*/, ""))));
      const { overLimit } = find(who, { query: d.name.replace(/\s*\(.*/, ""), restaurantName: d.place.name, maxPrice: 100 });
      if (Math.min(...here) <= 100) continue;
      expect(overLimit[0]).toMatchObject({ reason: "too_dear", lowestPrice: Math.min(...here), place: d.place.name });
      checked++;
    }
    expect(checked).toBeGreaterThan(50);
  });
});

describe("Devanagari", () => {
  /** Every word of every dish name, written by hand. A second spelling is common for some. */
  const HINDI: Record<string, string[]> = {
    aloo: ["आलू"], bhaji: ["भाजी"], bhature: ["भटूरे", "भटूरा"], bhel: ["भेल"], biryani: ["बिरयानी", "बिरियानी"], bowl: ["बाउल", "बोल"], brownie: ["ब्राउनी"], butter: ["बटर"], chaat: ["चाट"],
    chettinad: ["चेट्टीनाड", "चेट्टिनाड"], chicken: ["चिकन"], chikki: ["चिक्की"], chilli: ["चिली", "चिल्ली"], chocolate: ["चॉकलेट", "चाकलेट"], chole: ["छोले"], coastal: ["कोस्टल"], combo: ["कॉम्बो", "कोम्बो"],
    crab: ["क्रैब", "केकड़ा"], curry: ["करी"], custard: ["कस्टर्ड"], dabeli: ["दाबेली"], dal: ["दाल"], dosa: ["डोसा", "दोसा"], dum: ["दम"], egg: ["एग", "अंडा", "अंडे", "अण्डा"], fish: ["फिश", "फ़िश", "मछली"], fried: ["फ्राइड", "फ्राईड"],
    fruit: ["फ्रूट"], fry: ["फ्राई", "फ्राय"], grilled: ["ग्रिल्ड"], gulab: ["गुलाब"], hakka: ["हक्का"], hyderabadi: ["हैदराबादी"], idli: ["इडली"], jamun: ["जामुन"], jeera: ["जीरा"], josh: ["जोश"], kadai: ["कड़ाही", "कढ़ाई", "कड़ाई"],
    kathi: ["काठी"], khichdi: ["खिचड़ी"], kung: ["कुंग"], large: ["लार्ज"], lemon: ["लेमन"], makhani: ["मखनी"], manchurian: ["मंचूरियन", "मन्चूरियन"], masala: ["मसाला"], medu: ["मेदु", "मेदू"], millet: ["मिलेट"], mutton: ["मटन"],
    mysore: ["मैसूर"], noodles: ["नूडल्स"], paneer: ["पनीर"], pani: ["पानी"], pao: ["पाओ"], paratha: ["पराठा", "परांठा"], pav: ["पाव"], peanut: ["पीनट", "मूंगफली"], prawn: ["प्रॉन", "झींगा"], puri: ["पूरी", "पुरी"], quinoa: ["क्विनोआ", "किनोआ"],
    rasmalai: ["रसमलाई"], rava: ["रवा"], regular: ["रेगुलर"], rice: ["राइस", "चावल"], rogan: ["रोगन"], roll: ["रोल"], salad: ["सलाद"], sambar: ["सांभर", "सांबर"], schezwan: ["शेज़वान", "शेजवान"], special: ["स्पेशल"],
    sprouts: ["स्प्राउट्स"], thali: ["थाली"], tikka: ["टिक्का"], upma: ["उपमा"], vada: ["वड़ा", "वडा"], veg: ["वेज"],
  };
  it("covers every word of every dish name", () => {
    const all = new Set(dishes.flatMap((d) => d.name.toLowerCase().match(/[a-z0-9]+/g)!));
    expect([...all].filter((w) => !HINDI[w])).toEqual([]);
  });
  it.each(Object.entries(HINDI))("%s", (latin, spellings) => {
    for (const hindi of spellings) {
      const a = find(WHO[0], { query: hindi.normalize("NFC") }), b = find(WHO[0], { query: latin });
      expect(a.unread, hindi).toEqual([]);
      expect(a.groups, hindi).toEqual(b.groups);
      expect(find(WHO[0], { query: hindi.normalize("NFD") }).groups).toEqual(b.groups);
    }
  });
  it("reads whole names", () => {
    for (const [hindi, latin] of [["पनीर बटर मसाला", "paneer butter masala"], ["हैदराबादी चिकन बिरयानी", "hyderabadi chicken biryani"], ["सबसे सस्ता पनीर", "cheapest paneer"], ["बिना मूंगफली", "no peanut"]]) {
      const a = find(WHO[0], hindi);
      expect(a.unread, hindi).toEqual([]);
      expect([a.groups, a.relaxed]).toEqual([find(WHO[0], latin).groups, find(WHO[0], latin).relaxed]);
    }
  });
});

describe("Hindi that is not understood", () => {
  it.each(["मूंगफली से दिक्कत है", "अंडा से परेशानी"])("beside an allergen never makes that allergen the wish: %s", (query) => {
    const r = find(WHO[0], query);
    const allergen = query.startsWith("अंडा") ? "egg" : "peanut";
    expect(r.relaxed).toContain("query");
    expect(r.dishes.length).toBeGreaterThan(0);
    for (const d of r.dishes) expect(d.allergens).not.toContain(allergen);
    expect(r.unclear).toContain(allergen);
  });
  it("beside a wish leaves the wish alone", () => {
    const r = find(WHO[0], "मुझे गरमागरम पनीर चाहिए");
    expect(r.unread).toEqual(["गरमागरम"]);
    for (const d of r.dishes) expect(d.name).toMatch(/Paneer/);
  });
});

describe("a number in a dish name", () => {
  it.each(["chicken 65", "Chicken 65", "chicken-65", "paneer 65", "order chicken 65 under 400"])("is not dropped in silence: %s", (query) => {
    const r = find(WHO[0], query);
    expect(r.relaxed).toContain("query");
    expect(r.unread).toContain("65");
    expect(r.blocked).toEqual([]);
    expect(r.overLimit).toEqual([]);
  });
  it.each(["2 chicken biryani", "chicken biryani 2", "2x chicken biryani", "chicken biryani for 4", "chicken biryani for 30 people", "chicken biryani 30 plates", "chicken biryani under 400", "chicken biryani in 90 minutes"])("is still a number of plates, people, rupees or minutes: %s", (query) => {
    expect(find(WHO[0], query)).toMatchObject({ relaxed: [], unread: [] });
  });
  it("finds the dish if the menu has it", () => {
    const entry = catalogue.find((e) => e.restaurant.city === "Mumbai" && e.restaurant.isOpen && e.dish.name === "Chettinad Chicken")!;
    const menu = [...catalogue, { ...entry, dish: { ...entry.dish, id: "D9999", name: "Chicken 65" } }];
    const r = search(menu, { ...WHO[0], ...CITY_CENTRES.Mumbai }, { query: "chicken 65" });
    expect(r.relaxed).toEqual([]);
    expect(r.groups.flatMap((g) => g.dishes.map((d) => d.name))).toEqual(["Chicken 65"]);
  });
});
