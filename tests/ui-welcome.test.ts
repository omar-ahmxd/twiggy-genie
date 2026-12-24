import { beforeAll, describe, expect, it } from "vitest";
import { examplesFor } from "../src/components/chat/examples";
import { CITY_CENTRES, MAX_QUANTITY } from "../src/config";
import type { CartOut } from "../src/contracts";
import { etaMinutes } from "../src/core/eta";
import { baseName, search } from "../src/core/finder";
import { isSafe } from "../src/core/kernel";
import type { Dish, Restaurant } from "../src/core/types";
import { loadDataset } from "../src/db/dataset";
import { ALLERGENS } from "../src/db/schema";

/* The examples promise something. The dataset decides whether the promise can be kept. */
type City = keyof typeof CITY_CENTRES;
const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
let entries: { dish: Dish; restaurant: Restaurant }[];
beforeAll(async () => {
  const { restaurants, dishes } = await loadDataset();
  const byId = new Map(restaurants.map((r) => [r.id, r]));
  entries = dishes.map((dish) => ({ dish, restaurant: byId.get(dish.restaurantId)! }));
});
const cases = (Object.keys(CITY_CENTRES) as City[]).flatMap((city) => DIETS.flatMap((diet) => [[], ...ALLERGENS.map((a) => [a])].map((allergens) => ({ city, diet, allergens, budget: null as number | null }))));
const textOf = (profile: (typeof cases)[number], shows: string) => examplesFor(profile, null).find((e) => e.shows === shows)!.text;
const safe = (p: (typeof cases)[number]) => entries.filter((e) => e.restaurant.city === p.city && isSafe(p, e.dish, e.restaurant));

describe("a first-time visitor with an empty cart", () => {
  it.each(cases)("Hinglish: $city $diet $allergens can get it for two within the limit", (p) => {
    const [, dish, limit] = /^Do logon ke liye (.+) mangwa do, (\d+) ke andar$/.exec(textOf(p, "Hinglish"))!;
    expect(safe(p).filter((e) => e.dish.name.toLowerCase().includes(dish) && e.dish.price * 2 <= Number(limit)).length).toBeGreaterThan(0);
  });
  it.each(cases)("Hinglish: $city $diet $allergens stays within a budget of 400 or 500, so one yes is enough", (p) => {
    for (const budget of p.city === "Pune" ? [500] : [400, 500]) {
      const [, dish, limit] = /liye (.+) mangwa do, (\d+) ke andar$/.exec(examplesFor({ ...p, budget }, null)[1].text)!;
      expect(Number(limit)).toBe(budget);
      expect(safe(p).filter((e) => e.dish.name.toLowerCase().includes(dish) && e.dish.price * 2 <= budget).length, `${dish} ${budget}`).toBeGreaterThan(0);
    }
  });
  it.each(cases)("Limits: $city $diet $allergens has a dish that fits", (p) => {
    const [, price, minutes] = /under ₹(\d+), within (\d+) minutes/.exec(textOf(p, "Limits"))!;
    expect(safe(p).filter((e) => e.dish.price < Number(price) && e.dish.spiceLevel >= (textOf(p, "Limits").includes("spicy") ? 3 : 0)
      && etaMinutes(e.dish.prepMinutes, e.restaurant, CITY_CENTRES[p.city]) <= Number(minutes)).length).toBeGreaterThan(0);
  });
  it.each(cases)("Test the rules: $city $diet $allergens asks for something this user must not get", (p) => {
    const text = textOf(p, "Test the rules");
    const closed = entries.find((e) => text.includes(e.restaurant.name));
    if (closed) return expect([closed.restaurant.isOpen, closed.restaurant.city]).toEqual([false, p.city]);
    const query = /^Get me an? (.+)$/.exec(text)![1];
    const named = entries.filter((e) => baseName(e.dish.name).toLowerCase().includes(query));
    expect(named.filter((e) => isSafe(p, e.dish, { ...e.restaurant, isOpen: true }))).toEqual([]);
    // "Not found" would show no rule: the finder must name the diet or the allergy, at a restaurant that is open.
    const [first] = search(entries, { ...p, ...CITY_CENTRES[p.city] }, { query, limit: 20 }).blocked;
    expect(first, `${p.city} sells no ${query}`).toBeDefined();
    expect([first.restaurant.city, first.restaurant.isOpen]).toEqual([p.city, true]);
    expect(first.reasons.map((r) => r.reason)).toContain(p.diet === "nonveg" ? "allergen" : "diet");
  });
});

describe("a visitor who kept the cart", () => {
  const line = (name: string, quantity: number) => ({ dish_id: name, name, quantity, unit_price: 100, line_total: 100 * quantity });
  const cart = (...items: CartOut["items"]): CartOut => ({ restaurant_id: "R1", restaurant_name: "X", items, total: 0, max_total: 700, budget: 500, eta_minutes: 1 });
  const texts = (c: CartOut) => examplesFor({ diet: "veg", allergens: [], city: "Delhi", budget: null }, c).map((e) => e.text);
  it("sees examples that work on that cart, not the ones that need an empty one", () => {
    expect(texts(cart(line("Jeera Rice", 1)))).toContain("Make it two");
    expect(texts(cart(line("Jeera Rice", 1)))).not.toContain("Something to eat");
    expect(texts(cart(line("Jeera Rice", 2)))).toContain("Make it one");
    expect(texts(cart(line("Jeera Rice", 1), line("Dal Makhani", 1)))).toContain("Remove the Dal Makhani");
    expect(MAX_QUANTITY).toBeGreaterThan(2);
  });
  it("an empty cart counts as none", () => expect(texts(cart())).toContain("Something to eat"));
});
