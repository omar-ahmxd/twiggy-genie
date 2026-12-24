import { baseName } from "../core/finder";
import type { Found } from "./basket";
import type { Option } from "./messages";
import { phrases } from "./phrases";
import type { Reading } from "./reading";
import { latestLive, track } from "./orders";
import { nameHas, sayWhyNot, shop, sortOf } from "./shop";
import type { Desk } from "./turn";
import { CUISINES } from "../db/schema";
import { allergensNamed, type Allergen } from "../core/allergens";
import { allergensInWords, allergensOf, allowedBy, foodInName } from "./wishes";

/* Questions with an answer in the data. Code looks it up and says it, because a model quotes prices from memory. */

const titled = (dish: string) => dish.replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** Some dishes with this allergen that fit the other wishes. If those hide the best matches, the menus are looked through too. */
async function dishesWith(d: Desk, allergen: Allergen): Promise<Option[]> {
  const { basket } = d;
  const holds = (o: Option) => o.allergens.includes(allergen) && allowedBy(basket.wishes, o);
  const direct = await basket.search({ query: allergen.replace("_", " ") }, holds);
  if (direct.dishes.length >= 3) return direct.dishes;
  const all = await Promise.all(CUISINES.map((cuisine) => basket.search({ cuisine }, holds)));
  return [...new Map([...direct.dishes, ...all.flatMap((f) => f.dishes)].map((o) => [baseName(o.name), o])).values()].slice(0, 3);
}
/** "Is there anything with peanuts?" and "does it contain egg?" True if that was the question. */
async function answerAllergens(d: Desk, r: Reading, dish: string | null, details: (name: string | null) => Promise<{ name: string; allergens: string[] } | null>): Promise<boolean> {
  const { basket, language, user } = d;
  const stated = r.statements.filter((s) => s.kind === "food" && s.direction === "asks").flatMap((s) => allergensOf(s, d.text));
  // Sometimes the model reads the kind of question and forgets the food. Then the words say which.
  const forgotten = r.question === "contents" && dish === null && !r.statements.some((s) => s.kind === "food");
  const asked = [...new Set(forgotten ? allergensInWords(d.text) : stated)];
  if (asked.length === 0 || r.question === "price" || r.question === "compare_prices") return false;
  const named = dish !== null && allergensNamed(dish) === null ? dish : null;
  if (named !== null || (r.question === "contents" && dish === null && (basket.cart.items.length === 1 || d.offer?.dishes.length === 1) && /\b(it|this|that|isme(in)?|usme(in)?|is(me| mein))\b|इसमें|उसमें/i.test(d.text))) {
    if (r.question !== null && r.question !== "contents" && r.question !== "other") return false; // "do you have egg biryani?" asks for a dish
    const inCart = basket.cart.items.some((i) => named === null || nameHas(i.name, named));
    const kinds = named !== null && !inCart ? (await basket.search({ query: named }, () => true)).all.filter((o) => nameHas(o.name, named)) : [];
    const one = kinds.length > 0 ? null : await details(named);
    if (kinds.length === 0 && !one) return false;
    for (const a of asked) {
      const at = (has: boolean) => [...new Set(kinds.filter((o) => o.allergens.includes(a) === has).map((o) => o.restaurant_name))];
      d.say(one ? phrases.whetherIn(one.name, a, one.allergens.includes(a) ? [""] : [], [], language) : phrases.whetherIn(titled(named!), a, at(true), at(false), language));
    }
    return true;
  }
  const leftOut = asked.filter((a) => user.allergens.includes(a) || basket.wishes.avoid.includes(a));
  for (const a of leftOut.slice(0, 2)) d.say(phrases.leavingOut(a, await basket.listing(a), language));
  for (const a of asked.filter((x) => !leftOut.includes(x)).slice(0, 2)) {
    const [count, dishes] = await Promise.all([basket.listing(a), dishesWith(d, a)]);
    d.say(count === 0 && dishes.length === 0 ? phrases.noneLists(a, language)
      : dishes.length > 0 ? phrases.containing(a, count, dishes.map((o) => baseName(o.name)), language)
      : count ? phrases.noneFits(a, count, language) : phrases.cannotList(a, language));
    if (dishes.length > 0 && !d.bill && !d.isAsking()) d.write({ type: "data-options", data: { dishes, quantity: 1 } });
  }
  return true;
}

/** Answers the question, or returns false: then the model may. */
export async function answerFact(d: Desk, r: Reading, stated: Set<string>): Promise<boolean> {
  const { basket, language, user } = d;
  const dishes = r.items.flatMap((i) => (i.dish ? [i.dish] : []));
  const dish = dishes[0] ?? null;
  const count = r.items[0]?.quantity ?? null; // "What can we three get for 250 each?" The cards keep it.
  const find = (query: string | null, sort: Parameters<typeof basket.search>[0]["sort"]): Promise<Found> => basket.search({
    ...(query && { query }), ...(r.cuisine && { cuisine: r.cuisine }), ...(r.restaurant && { restaurant_name: r.restaurant }), ...(sort && { sort }),
  }, (o) => allowedBy(basket.wishes, o));
  const show = (options: Option[]) => { const dishes = options.filter((o) => allowedBy(basket.wishes, o)); if (!d.bill && dishes.length > 0) d.write({ type: "data-options", data: { dishes, quantity: 1 } }); };
  /** The dish that "it" means: on the bill, on a card, or else from the menu. */
  const inSight = (name: string | null): Pick<Option, "name" | "price" | "spice_level" | "allergens" | "eta_minutes"> | null => {
    const cards = d.offer?.dishes ?? [];
    return (name ? cards.find((o) => nameHas(o.name, name)) : cards.length === 1 ? cards[0] : null) ?? null;
  };
  async function details(name: string | null) {
    const { cart } = basket;
    const line = name ? cart.items.find((i) => nameHas(i.name, name)) : cart.items.length === 1 ? cart.items[0] : undefined;
    if (line) { const menu = await basket.menu(cart.restaurant_id!); const here = menu.result.dishes?.find((o) => o.id === line.dish_id); if (here) return here; }
    return inSight(name) ?? (name ? (await basket.exists(name)).dish : null);
  }

  if (await answerAllergens(d, r, dish, details)) return true;
  // "What is the best rated biryani?" has one answer, whatever kind of question it is.
  // "What do you have that is spicy?" names no dish, so it asks for dishes that fit.
  switch ((r.best && r.question !== "price") || (dishes.length === 0 && !r.best && stated.size > 0 && r.question !== "address" && r.question !== "about_genie") ? "availability" : r.question) {
    case "address": d.say(phrases.address(user.address, language)); return true;
    case "about_genie": d.say(phrases.aboutGenie(language)); return true;
    case "compare_prices": {
      if (dishes.length < 2) return false;
      const found: { what: string; price: number }[] = [];
      for (const name of dishes.slice(0, 3)) {
        const result = await find(name, "price_low_to_high");
        if (result.exact) found.push({ what: titled(name), price: result.dishes[0].price }); else await sayWhyNot(d, name, result);
      }
      found.sort((a, b) => a.price - b.price);
      if (found.length > 1) d.say(phrases.comparison(found, language));
      return true;
    }
    case "price": {
      const line = dish && !r.best ? basket.cart.items.find((i) => nameHas(i.name, dish)) : undefined;
      if (line) { d.say(phrases.priceInCart(line.name, line.unit_price, language)); return true; }
      if (!dish && !r.best && !r.cuisine) return false;
      const best = r.best === "dearest" || r.best === "cheapest" ? r.best : null;
      const result = await find(dish, best === "dearest" ? "price_high_to_low" : "price_low_to_high");
      if (!result.exact) { if (dish) await sayWhyNot(d, dish, result); else return false; show(result.dishes); return true; }
      d.say(best ? phrases.best(best, result.dishes[0], language) : phrases.startsAt(titled(dish ?? r.cuisine ?? ""), result.dishes[0], language));
      show(result.dishes);
      return true;
    }
    case "availability": {
      if (!dish && !r.cuisine && !r.best && !r.restaurant && stated.size === 0) return false;
      // "Is there a paneer tikka for less than 180?" is about that dish. If it costs more, other dishes are no answer.
      const limit = Math.min(basket.wishes.total ?? Infinity, basket.wishes.each ?? Infinity);
      if (dish && (!r.best || r.best === "cheapest") && limit < Infinity) {
        const lowest = await find(dish, "price_low_to_high");
        if (lowest.exact && lowest.dishes[0].price > limit) { d.say(phrases.notUnder(titled(dish), limit, lowest.dishes[0], language)); return true; }
        if (lowest.exact && (stated.has("total") || stated.has("each"))) { d.say(phrases.startsAt(titled(dish), lowest.dishes[0], language)); show(lowest.dishes.filter((o) => o.price <= limit)); return true; }
      }
      if (dish && (await find(dish, sortOf(r.best).sort)).exact) d.say(phrases.available(titled(dish), language));
      await shop(d, { items: dish ? [{ change: "add", dish, quantity: null, replaces: null }] : count !== null ? [{ change: "add", dish: null, quantity: count, replaces: null }] : [], cuisine: r.cuisine, restaurant: r.restaurant, best: r.best, compared: null }, { asking: true, stated });
      return true;
    }
    case "spice": case "contents": case "minutes": {
      if (r.question === "minutes" && !dish && !d.offer && basket.cart.items.length === 0 && latestLive(d)) { await track(d); return true; }
      if (r.question === "minutes" && basket.cart.eta_minutes && (!dish || basket.cart.items.some((i) => nameHas(i.name, dish)))) {
        d.say(phrases.minutesOf(basket.cart.items.map((i) => baseName(i.name)).join(", "), basket.cart.eta_minutes, language));
        return true;
      }
      const known = r.question === "minutes" && dish ? (await find(dish, "delivery_time")).dishes[0] : await details(dish);
      if (!known) { if (dish) { await sayWhyNot(d, dish, { unavailable: [], relaxed: [], dishes: [] }); return true; } return false; }
      d.say(r.question === "spice" ? phrases.spiceOf(known, language) : r.question === "contents" ? phrases.contentsOf(known, language, foodInName(basket.wishes.foods, known.name)) : phrases.minutesOf(known.name, known.eta_minutes, language));
      if (!basket.cart.items.some((i) => i.name === known.name) && "restaurant_name" in known) show([known as Option]);
      return true;
    }
    default: return false;
  }
}
