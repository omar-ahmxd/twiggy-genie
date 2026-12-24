import { MIN_NAME_SCORE } from "../config";
import type { Sort } from "../contracts";
import { allergensNamed, isOneKind, type Allergen } from "./allergens";
import { etaMinutes, haversineKm } from "./eta";
import { isSafe, violations, type Violation } from "./kernel";
import { isExclusionWord, type Menu } from "./negation";
import { foodInDish, isKnownFood } from "./ingredients";
import { interpret, isFiller, words, type Cuisine, type SearchRequest } from "./query";
import { createSpeller } from "./spelling";
import type { CatalogueEntry, Dish, Restaurant, User } from "./types";

export { interpret, type SearchRequest };
export type FinderUser = Pick<User, "diet" | "allergens" | "city" | "lat" | "lng">;

/* ---------- words ---------- */

/** "Paneer Biryani (Large)" and "Paneer Biryani" are the same dish in different sizes. */
export const baseName = (name: string) => name.replace(/\s*\(.*/, "");

function jaccard(a: Set<string>, b: Set<string>): number {
  const shared = [...a].filter((x) => b.has(x)).length;
  return shared === 0 ? 0 : shared / (a.size + b.size - shared);
}

function trigrams(text: string): Set<string> {
  const padded = `  ${(text.toLowerCase().match(/[a-z0-9]+/g) ?? []).join(" ")} `;
  return new Set(Array.from({ length: Math.max(0, padded.length - 2) }, (_, i) => padded.slice(i, i + 3)));
}

/** 0 to 1: half shared words, half shared letter triples (Dice). */
export function nameScore(a: string, b: string): number {
  const [x, y] = [trigrams(a), trigrams(b)];
  const shared = [...x].filter((t) => y.has(t)).length;
  return 0.5 * jaccard(new Set(words(a)), new Set(words(b))) + shared / (x.size + y.size);
}

/* ---------- restaurant names ---------- */

const numbersIn = (name: string): string[] => name.match(/\d+/g) ?? [];
const withoutNumbers = (name: string) => name.replace(/\d+/g, " ").trim();

const sameWords = (a: string, b: string) => words(withoutNumbers(a)).join(" ") === words(withoutNumbers(b)).join(" ");
const ID = /^r\d{3}$/i;
/** Above this, a name without its number is that restaurant with a typing error. */
const SAME_NAME = 0.5;

export type RestaurantMatch = {
  restaurant: Restaurant | null;
  /** Other open restaurants that the name fits equally well: "Dosa Junction" is number 7 and number 97. */
  others: Restaurant[];
  exact: boolean;
  requestedIsClosed: boolean;
  /** A closed restaurant that the user meant, or may have meant. */
  closedName: string | null;
};

/**
 * Every restaurant name ends in a number that no other one has. So a number that exists in this city
 * decides, even if the words are wrong. Without one the words decide, also for a closed restaurant.
 * Otherwise the closest open name wins, if it is close enough.
 */
export function matchRestaurant(name: string, inCity: Restaurant[], minScore = MIN_NAME_SCORE): RestaurantMatch {
  const closest = (to: (r: Restaurant) => number) => inCity.map((restaurant) => ({ restaurant, score: to(restaurant) }))
    .sort((a, b) => b.score - a.score || a.restaurant.id.localeCompare(b.restaurant.id));
  const found = (restaurant: Restaurant, exact: boolean) => ({ restaurant, others: [], exact, requestedIsClosed: false, closedName: null });

  const isId = ID.test(name.trim());
  const same = inCity.find((r) => (isId ? r.id === name.trim().toUpperCase() : words(r.name).join(" ") === words(name).join(" ")));
  if (isId && !same) return { restaurant: null, others: [], exact: false, requestedIsClosed: false, closedName: null };
  const numbered = inCity.filter((r) => numbersIn(r.name).some((n) => numbersIn(name).includes(n)));
  const byNumber = same ?? (numbered.length === 1 ? numbered[0] : undefined);
  if (byNumber?.isOpen) return found(byNumber, byNumber === same);

  let closed = byNumber;
  if (!closed) {
    const namesakes = inCity.filter((r) => sameWords(r.name, name));
    const [first, ...others] = namesakes.filter((r) => r.isOpen);
    if (first) {
      const alone = namesakes.length === 1 && numbersIn(name).length === 0;
      return { ...found(first, alone), others, closedName: namesakes.find((r) => !r.isOpen)?.name ?? null };
    }
    const [top] = closest((r) => nameScore(withoutNumbers(name), withoutNumbers(r.name)));
    if (top && top.score >= SAME_NAME && !top.restaurant.isOpen) closed = top.restaurant;
  }
  const nearest = closest((r) => nameScore(name, r.name)).find((x) => x.restaurant.isOpen && x.score >= minScore)?.restaurant;
  return { restaurant: nearest ?? null, others: [], exact: false, requestedIsClosed: closed !== undefined, closedName: closed?.name ?? null };
}

/** What the catalogue tells us about language: how dishes are spelt, and that names look like "Spice House 7". */
function learn(catalogue: CatalogueEntry[]) {
  const spell = createSpeller(catalogue.map((e) => e.dish.name));
  const dishNames = [...new Set(catalogue.map((e) => baseName(e.dish.name)))].map((name) => words(name));
  const menu: Menu = {
    spell,
    // In the order of the name: "masala dosa" is a dish, "biryani egg" is a dish and an egg.
    together: (typed) => { const all = typed.flatMap((w) => spell(w) ?? [w]); return dishNames.some((name) => { let i = 0; for (const w of name) if (w === all[i]) i++; return i === all.length; }); },
  };
  const types = new Set(catalogue.map((e) => words(withoutNumbers(e.restaurant.name)).at(-1)!));
  const namePattern = new RegExp(String.raw`(?:\b([a-z]+)\s+)?\b(${[...types].join("|")})\b(?!\s+deliver)(?:\s+(\d+)\b(?!\s*(?:min|h(?:ou)?rs?\b|rs|rupee|people|person|plate)))?|\br\d{3}\b`, "gi");
  return { menu, namePattern };
}
const learned = new WeakMap<CatalogueEntry[], ReturnType<typeof learn>>();

/** Puts a mark in the place of every restaurant name, so that the reading treats "Dosa House 41" as one thing. */
function markNames(query: string, pattern: RegExp): { text: string; names: string[] } {
  const names: string[] = [];
  const text = query.replaceAll("@", " ").replace(pattern, (whole: string, brand?: string, type?: string, number?: string) => {
    const hasBrand = brand !== undefined && !isFiller(brand.toLowerCase()) && !isExclusionWord(brand.toLowerCase());
    if (type !== undefined && !hasBrand && number === undefined) return whole; // "at my house"
    const name = hasBrand || !brand ? whole : whole.slice(brand.length);
    return `${whole.slice(0, whole.length - name.length)} @p${names.push(name.trim()) - 1} `;
  });
  return { text, names };
}

/* ---------- ranking ---------- */

type Reference = { name: string; cuisine: Cuisine; spiceLevel: number; price: number };

/** How close a dish is to what was asked for. Used by search, substitutes and refusals. */
function closeness(entry: CatalogueEntry, user: FinderUser, wanted: Reference | null): number {
  const { dish, restaurant } = entry;
  let score = dish.rating / 5 - Math.min(haversineKm(restaurant, user), 50) / 50;
  if (wanted) {
    score += 3 * jaccard(new Set(words(baseName(dish.name))), new Set(words(baseName(wanted.name))));
    score += restaurant.cuisine === wanted.cuisine ? 1 : 0;
    score += 0.5 * (1 - Math.abs(dish.spiceLevel - wanted.spiceLevel) / 5);
    score += 0.5 * (1 - Math.min(Math.abs(dish.price - wanted.price) / wanted.price, 1));
  }
  return score;
}

const toReference = ({ dish, restaurant }: CatalogueEntry): Reference => ({
  name: dish.name, cuisine: restaurant.cuisine, spiceLevel: dish.spiceLevel, price: dish.price,
});

const best = <T>(items: T[], score: (item: T) => number, tie: (item: T) => string): T[] =>
  items.map((item) => ({ item, s: score(item) }))
    .sort((a, b) => b.s - a.s || (tie(a.item) < tie(b.item) ? -1 : 1))
    .map((x) => x.item);

/**
 * Up to `count` safe replacements with different names: same restaurant first, else the user's city.
 * With `restaurantId`, only that restaurant.
 */
export function substitutes(
  catalogue: CatalogueEntry[], user: FinderUser, original: CatalogueEntry,
  limits: { maxPrice?: number; maxSpice?: number; restaurantId?: string } = {}, count = 3,
): CatalogueEntry[] {
  const safe = catalogue.filter((e) =>
    e.dish.id !== original.dish.id &&
    isSafe(user, e.dish, e.restaurant) &&
    e.dish.price <= (limits.maxPrice ?? Infinity) &&
    e.dish.spiceLevel <= (limits.maxSpice ?? Infinity));
  const here = safe.filter((e) => e.restaurant.id === (limits.restaurantId ?? original.restaurant.id));
  const pool = here.length > 0 || limits.restaurantId ? here : safe.filter((e) => e.restaurant.city === user.city);
  const wanted = toReference(original);
  const seen = new Set<string>();
  return best(pool, (e) => closeness(e, user, wanted), (e) => e.dish.id)
    .filter((e) => !seen.has(baseName(e.dish.name)) && seen.add(baseName(e.dish.name)))
    .slice(0, count);
}

/* ---------- search with constraint relaxation ---------- */

/** What dropping each filter costs. Cheaper filters are given up first. Safety is not in here. */
const COST = { restaurant_name: 1, query: 2, cuisine: 3, spice: 3.5, max_eta_minutes: 4, min_rating: 4, min_price: 5, max_price: 5 };
export type SoftFilter = keyof typeof COST;

export type OverLimit = {
  name: string;
  /** Given if the user named a restaurant that has the dish. */
  place?: string;
} & ({ reason: "too_dear"; lowestPrice: number; earliestMinutes?: undefined; limit: number; within?: number }
  | { reason: "too_slow"; earliestMinutes: number; lowestPrice?: undefined; limit: number; within?: number });

/** Something in the request, not in the profile, that rules a dish out. */
export type RuledOut = { reason: "allergen" | "diet" | "other"; because: string };
/** `reasons` come from the profile and the restaurant, `ruledOut` from this request. */
export type Blocked = CatalogueEntry & { reasons: Violation[]; ruledOut: RuledOut[] };

/**
 * Why nobody offers a dish that was asked for, one entry per name. A copy at an open restaurant explains it before a closed one:
 * if ten open restaurants have the dish with peanuts, the reason is the peanuts. Then the copy with the fewest obstacles counts.
 */
function whyBlocked(asked: CatalogueEntry[], user: FinderUser, ruledOut: (e: CatalogueEntry) => RuledOut[]): Blocked[] {
  const seen = new Set<string>();
  return asked.map((e) => ({ ...e, reasons: violations(user, e.dish, e.restaurant), ruledOut: ruledOut(e) }))
    .sort((a, b) => Number(b.restaurant.isOpen) - Number(a.restaurant.isOpen) || a.reasons.length + a.ruledOut.length - b.reasons.length - b.ruledOut.length || a.reasons.length - b.reasons.length)
    .filter((e) => !seen.has(baseName(e.dish.name)) && seen.add(baseName(e.dish.name)));
}

export type SearchResult = {
  /** `total` counts all matching dishes of the restaurant, `dishes` holds the best few. */
  groups: { restaurant: Restaurant; dishes: Dish[]; total: number }[];
  /** How many restaurants match. `groups` holds the best few. */
  restaurantCount: number;
  relaxed: SoftFilter[];
  restaurantMatch: (RestaurantMatch & { requested: string }) | null;
  /** Dishes the user asked for that exist in the city, but that are not on offer, and why. Never offered as an option. */
  blocked: Blocked[];
  /** The dish that was asked for exists and is safe, but not within the price or time limit. */
  overLimit: OverLimit[];
  sort: Sort;
  /** Spellings that were read as a menu word. */
  corrected: { from: string; to: string }[];
  /** Parts of the query that could not be applied. */
  unread: string[];
  /** Words near an exclusion that could be meant either way. */
  unclear: string[];
  /** Foods taken for a wish only because of a comma: "no fish, chicken". */
  assumed: string[];
  /** Foods that the request rules out, but that no dish is named after. They are in `unread` too. */
  unchecked: string[];
  /** True if `relaxed` names the query for no other reason than `unchecked`. */
  onlyUnchecked: boolean;
  /** Allergens that the user asked for: how many dishes at open restaurants of the city list them, and how many of those this user can order. */
  listed: { allergen: Allergen; dishes: number; forUser: number }[];
  /** What the filter really left out because the request rules it out. */
  leftOut: string[];
  /** Several restaurants have the name that the user gave. */
  namesakes: boolean;
};

/**
 * Every safe dish is charged for the filters it fails. The lowest charge is the smallest
 * sacrifice that gives a result, so one pass finds the exact best relaxation.
 */
export function search(catalogue: CatalogueEntry[], user: FinderUser, request: SearchRequest): SearchResult {
  const known = learned.get(catalogue) ?? learn(catalogue);
  learned.set(catalogue, known);
  const inCity = catalogue.filter((e) => e.restaurant.city === user.city);
  const cityRestaurants = [...new Map(inCity.map((e) => [e.restaurant.id, e.restaurant])).values()];

  const { text, names } = markNames(request.query ?? "", known.namePattern);
  const r = interpret({ ...request, query: text }, known.menu);
  const nameOf = (mark: string) => names[Number(mark.slice(2))] ?? mark;
  const [wantedPlace, ...otherPlaces] = r.places.map(nameOf);
  let named: string | undefined = request.restaurantName ?? wantedPlace;

  const corrected: SearchResult["corrected"] = [...r.corrected];
  let unknown: string[] = [];
  /** Words that also stand for an allergen in the data: "peanuts" finds Lemon Rice too, "peanut chikki" its name. */
  const asAllergen = new Map<string, Allergen[]>();
  const oneKind: string[] = [];
  const onTheMenu = (typed: string[]) => typed.flatMap((word) => {
    const allergens = allergensNamed(word);
    if (allergens && !(isOneKind(word) && known.menu.spell(word))) {
      asAllergen.set(word, allergens);
      if (isOneKind(word)) oneKind.push(word);
      return word;
    }
    const menu = known.menu.spell(word);
    if (!menu) unknown.push(word);
    else if (menu.join(" ") !== word) corrected.push({ from: word, to: menu.join(" ") });
    return menu ?? [];
  });
  const has = (dish: Dish, word: string) => words(dish.name).includes(word);
  const numberInName = (n: string) => known.menu.spell(n)?.join() === n;
  let dishWords = onTheMenu([...r.dishWords, ...r.numbers.filter(numberInName)]);
  const hasAllNames = (dish: Dish) => dishWords.every((w) => has(dish, w));
  // "Egg biryani" is the name of a dish, "eggs" alone is not.
  if (dishWords.length > 1 && catalogue.some((e) => hasAllNames(e.dish))) asAllergen.clear();
  const hasAllWords = (dish: Dish) => dishWords.every((w) => has(dish, w) || asAllergen.get(w)?.some((a) => dish.allergens.includes(a)));

  if (!named && !r.excludes && r.dishWords.length > 0 && (unknown.length > 0 || !catalogue.some((e) => hasAllWords(e.dish)))) {
    // Not a dish anywhere, so it may be a restaurant name put in the wrong field. The words must
    // be similar by themselves: the 10 in "10 pizzas" is not Tiffin Hub 10.
    const minScore = dishWords.length > 0 ? 0.5 : MIN_NAME_SCORE;
    const similar = cityRestaurants.some((x) => nameScore(withoutNumbers(request.query!), withoutNumbers(x.name)) >= minScore);
    const m = matchRestaurant(request.query!, cityRestaurants, minScore);
    if (similar && (m.restaurant || m.closedName)) {
      named = request.query;
      dishWords = [];
      unknown = [];
      corrected.length = 0;
      // "Sweet" and "Spice" were part of the name, not a wish.
      Object.assign(r, { cuisine: request.cuisine, minSpice: request.minSpice, maxSpice: request.maxSpice });
    }
  }
  if (named !== request.query || !named) unknown.push(...r.numbers.filter((n) => !numberInName(n)));
  const match = named ? { ...matchRestaurant(named, cityRestaurants), requested: named } : null;
  const fitsName = new Set(match?.restaurant ? [match.restaurant, ...match.others].map((x) => x.id) : []);
  const unread = [...r.unread, ...unknown, ...oneKind, ...otherPlaces];

  // Everything below is applied by `ruledOut`. What cannot be applied goes into `unread`, so nothing is claimed that was not done.
  const avoidAllergens = [...new Set([...r.avoidAllergens, ...r.guessedAllergens])];
  // A word is applied if a dish name holds it or if the recipe table knows it (core/ingredients.ts). Else it is unchecked.
  const avoidWords = [...new Set(r.avoidWords)].filter((w) => known.menu.spell(w)?.join(" ") === w || isKnownFood(w));
  const unchecked = [...new Set(r.avoidWords)].filter((w) => !avoidWords.includes(w));
  unread.push(...unchecked);
  const avoidDishes = r.avoidDishes.map((list) => list.flatMap((w) => known.menu.spell(w) ?? [w]));
  const avoidPlaces = new Map<string, string>();
  const unclear = [...new Set(r.unclear.map((w) => (w.startsWith("@") ? nameOf(w) : w)))];
  for (const name of r.avoidPlaces.map(nameOf)) {
    const isSame = (x: Restaurant) => (ID.test(name) ? x.id === name.toUpperCase() : numbersIn(name).length > 0 ? words(x.name).join(" ") === words(name).join(" ") : sameWords(x.name, name));
    const exact = cityRestaurants.filter(isSame);
    const near = exact.length > 0 ? exact : cityRestaurants.filter((x) => numbersIn(x.name).some((n) => numbersIn(name).includes(n)));
    if (exact.length === 0) unread.push(name);
    for (const x of near) avoidPlaces.set(x.id, x.name);
  }
  const allRead = unread.every((w) => unchecked.includes(w)) && unclear.length === 0;
  const queryNotUsed = unread.length > 0 || unclear.length > 0 || (!!request.query?.trim() && !r.used && !named);

  /** What the user ruled out in this request. Like safety, it is never relaxed. */
  const reasonsOut = ({ dish, restaurant }: CatalogueEntry): RuledOut[] => {
    const diet = r.jainOnly && !(dish.vegType === "veg" && dish.jainFriendly) ? "jain" : r.vegOnly && dish.vegType !== "veg" ? "veg" : r.meat === "never" && dish.vegType === "nonveg" ? "eggetarian" : null;
    const allergens = dish.allergens.filter((a) => avoidAllergens.includes(a) && !user.allergens.includes(a)); // the profile rules those out already
    const other = [
      ...avoidWords.filter((w) => has(dish, w) || foodInDish(w, dish.name) === "yes"), ...avoidDishes.filter((list) => list.every((w) => has(dish, w))).map((list) => list.join(" ")),
      ...(avoidPlaces.has(restaurant.id) ? [restaurant.name] : []), ...(r.avoidCuisines.includes(restaurant.cuisine) ? [restaurant.cuisine] : []),
    ];
    return [
      ...(allergens.length > 0 ? [{ reason: "allergen" as const, because: allergens.join(", ") }] : []), ...(diet && diet !== user.diet ? [{ reason: "diet" as const, because: diet }] : []),
      ...(other.length > 0 ? [{ reason: "other" as const, because: other.join(", ") }] : []),
    ];
  };
  const ruledOut = (e: CatalogueEntry) => reasonsOut(e).length > 0;

  const likeness = (e: CatalogueEntry) => jaccard(new Set(dishWords), new Set(words(baseName(e.dish.name))));
  const wantedDish = dishWords.length > 0 ? best(catalogue.filter((e) => !ruledOut(e)), likeness, (e) => e.dish.id)[0] : undefined;
  const wanted = wantedDish && dishWords.some((w) => has(wantedDish.dish, w)) ? toReference(wantedDish) : null;

  const eta = ({ dish, restaurant }: CatalogueEntry) => etaMinutes(dish.prepMinutes, restaurant, user);
  const failed = ({ dish, restaurant }: CatalogueEntry): SoftFilter[] => {
    const out: SoftFilter[] = [];
    if (named && !fitsName.has(restaurant.id)) out.push("restaurant_name");
    if (!hasAllWords(dish) || (r.meat === "only" && dish.vegType !== "nonveg")) out.push("query");
    if (r.cuisine && restaurant.cuisine !== r.cuisine) out.push("cuisine");
    if (dish.spiceLevel < (r.minSpice ?? 0) || dish.spiceLevel > (r.maxSpice ?? 5)) out.push("spice");
    if (r.maxEtaMinutes !== undefined && etaMinutes(dish.prepMinutes, restaurant, user) > r.maxEtaMinutes) out.push("max_eta_minutes");
    if (dish.rating < (r.minRating ?? 0)) out.push("min_rating");
    if (dish.price < (r.minPrice ?? 0)) out.push("min_price");
    if (dish.price > (r.maxPrice ?? Infinity)) out.push("max_price");
    return out;
  };

  const candidates = inCity
    .filter((e) => isSafe(user, e.dish, e.restaurant) && !ruledOut(e))
    .map((entry) => {
      const missing = failed(entry);
      return { entry, missing, cost: missing.reduce((sum, f) => sum + COST[f], 0) };
    });
  const lowest = Math.min(...candidates.map((c) => c.cost));
  // Two different sets can cost the same, so commit to one set and report exactly that.
  const dropped = candidates.find((c) => c.cost === lowest)?.missing ?? [];
  const pool = candidates.filter((c) => c.missing.every((f) => dropped.includes(f))).map((c) => c.entry);

  // If a limit had to give way, exceed it by as little as possible.
  const overshoot = ({ dish, restaurant }: CatalogueEntry) => {
    const over = (value: number, limit?: number) => (limit ? Math.max(0, value - limit) / limit : 0);
    const under = r.minPrice ? Math.max(0, r.minPrice - dish.price) / r.minPrice : 0;
    return over(dish.price, r.maxPrice) + under + over(eta({ dish, restaurant }), r.maxEtaMinutes);
  };
  const groups = new Map<string, SearchResult["groups"][number]>();
  const score = (e: CatalogueEntry) => closeness(e, user, wanted) - 5 * overshoot(e) + (asAllergen.size > 0 && hasAllNames(e.dish) ? 100 : 0); // a name comes first
  const sort = r.sort ?? "best_match";
  const key: Record<Sort, (e: CatalogueEntry) => number> = {
    best_match: () => 0, price_low_to_high: (e) => e.dish.price, price_high_to_low: (e) => -e.dish.price, rating: (e) => -e.dish.rating, delivery_time: eta,
  };
  const ranked = best(pool, score, (e) => e.dish.id).sort((a, b) => key[sort](a) - key[sort](b)); // equal ones stay in order of match
  for (const { dish, restaurant } of ranked) {
    const group = groups.get(restaurant.id) ?? { restaurant, dishes: [], total: 0 };
    group.total += 1;
    if (group.dishes.length < 5) group.dishes.push(dish);
    groups.set(restaurant.id, group);
  }

  // Only if nobody could offer the dish: then the user should hear why, not that it does not exist.
  const isAsked = (e: CatalogueEntry) => dishWords.length > 0 && unknown.length === 0 && hasAllWords(e.dish);
  const blocked = candidates.some((c) => isAsked(c.entry)) ? [] : whyBlocked(inCity.filter(isAsked), user, reasonsOut);

  // The dish exists, but no size of it at any restaurant is within the limits. Then the user should hear what it takes.
  const asked = candidates.filter((c) => isAsked(c.entry)).map((c) => c.entry);
  const askedThere = named ? asked.filter((e) => fitsName.has(e.restaurant.id)) : [];
  const offers = askedThere.length > 0 ? askedThere : asked;
  const inPrice = offers.filter((e) => e.dish.price <= (r.maxPrice ?? Infinity)), inTime = offers.filter((e) => eta(e) <= (r.maxEtaMinutes ?? Infinity));
  const overLimit: OverLimit[] = [];
  if (offers.length > 0 && !inPrice.some((e) => inTime.includes(e))) {
    const about = (e: CatalogueEntry) => ({
      name: dishWords.every((w) => words(baseName(e.dish.name)).includes(w)) ? baseName(e.dish.name) : e.dish.name,
      ...(askedThere.length > 0 && { place: e.restaurant.name }),
    });
    const least = (list: CatalogueEntry[], value: (e: CatalogueEntry) => number) => best(list, (e) => -value(e), (e) => e.dish.id)[0];
    const cheapest = least(inTime.length > 0 ? inTime : offers, (e) => e.dish.price), quickest = least(inPrice.length > 0 ? inPrice : offers, eta);
    if (r.maxPrice !== undefined && cheapest.dish.price > r.maxPrice) {
      overLimit.push({ ...about(cheapest), reason: "too_dear", lowestPrice: cheapest.dish.price, limit: r.maxPrice, ...(r.maxEtaMinutes !== undefined && inTime.length > 0 && { within: r.maxEtaMinutes }) });
    }
    if (r.maxEtaMinutes !== undefined && eta(quickest) > r.maxEtaMinutes) {
      overLimit.push({ ...about(quickest), reason: "too_slow", earliestMinutes: eta(quickest), limit: r.maxEtaMinutes, ...(r.maxPrice !== undefined && inPrice.length > 0 && { within: r.maxPrice }) });
    }
  }

  const listed = [...new Set([...asAllergen.values()].flat())].map((allergen) => {
    const lists = (e: CatalogueEntry) => e.dish.allergens.includes(allergen);
    return { allergen, dishes: inCity.filter((e) => e.restaurant.isOpen && lists(e)).length, forUser: inCity.filter((e) => isSafe(user, e.dish, e.restaurant) && lists(e)).length };
  });

  // Among namesakes, the pick is the one that heads the list.
  const head = [...groups.values()][0]?.restaurant;
  const pick = match?.others.find((x) => x.id === head?.id);
  const namesakes = (match?.others.length ?? 0) > 0;
  if (match && pick) Object.assign(match, { restaurant: pick, others: [match.restaurant!, ...match.others.filter((x) => x !== pick)] });
  const shown = [...groups.values()].slice(0, r.limit ?? 5);
  if (match) match.others = match.others.filter((x) => shown.some((g) => g.restaurant.id === x.id)); // name only what is in the list

  return {
    groups: shown, namesakes,
    restaurantCount: groups.size, blocked, overLimit, sort,
    relaxed: queryNotUsed && !dropped.includes("query") ? [...dropped, "query"] : dropped,
    restaurantMatch: match,
    corrected: corrected.filter((c, i) => corrected.findIndex((x) => x.from === c.from) === i),
    unread: [...new Set(unread)], unclear, assumed: r.assumed, listed, unchecked, onlyUnchecked: unchecked.length > 0 && allRead && !dropped.includes("query"),
    leftOut: [
      ...avoidAllergens.map((a) => a.replace("_", " ")), ...avoidWords, ...avoidDishes.map((list) => list.join(" ")), ...r.avoidCuisines, ...avoidPlaces.values(),
      ...(r.meat === "never" ? ["meat"] : []),
    ],
  };
}
