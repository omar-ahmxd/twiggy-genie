import type { Sort, ToolOutput } from "../contracts";
import { MAX_QUANTITY } from "../config";
import { baseName } from "../core/finder";
import type { Found, SearchInput } from "./basket";
import { askToChange, isUnsafe, showBill } from "./bill";
import { isPlainYes, isSame } from "./consent";
import type { GenieData, Option, Raise } from "./messages";
import { phrases } from "./phrases";
import { type Item, type Reading, type Request } from "./reading";
import type { Desk, PastOrder } from "./turn";
import { allowedBy, dietAllows, foodInName } from "./wishes";

/* Finds dishes and changes the cart. All of it is code: the model has only said what the user is looking for. */

const SPICY = 3;
const SORT: Record<NonNullable<Request["best"]>, Sort> = { cheapest: "price_low_to_high", dearest: "price_high_to_low", top_rated: "rating", fastest: "delivery_time" };
export const sortOf = (best: Request["best"]) => (best ? { sort: SORT[best] } : {});

const POINTING = new Set(["the", "that", "this", "my", "it", "one", "same"]);
const words = (text: string) => (baseName(text).toLowerCase().match(/[a-z0-9]{2,}/g) ?? []).filter((w) => !POINTING.has(w));
export const nameHas = (name: string, wanted: string) => { const known = words(name), all = words(wanted); return all.length > 0 && all.every((w) => known.includes(w)); };
/** The cart lines that a name means, or the only line if there is no name. */
function linesFor(d: Desk, name: string | null) {
  const { items } = d.basket.cart;
  if (!name) return items.length === 1 ? [...items] : [];
  const same = items.filter((i) => isSame(baseName(i.name), baseName(name)));
  return same.length > 0 ? same : items.filter((i) => nameHas(i.name, name));
}
const portions = (d: Desk, quantity: number) => {
  if (quantity > MAX_QUANTITY) d.say(phrases.atMost(d.language));
  return Math.min(MAX_QUANTITY, Math.max(1, quantity));
};

/** `asking`: the user wants to see dishes, not to order one. `act`: an order without a dish name, so Genie picks. `stated`: kinds of wish that this very message holds. */
export type Aim = { asking?: boolean; act?: boolean; useDefault?: boolean; stated?: Set<string>; previous?: Request | null };

/** True if a question or cards now wait for the user, so that no bill may follow. */
type Open = boolean;

export async function shop(d: Desk, r: Request, aim: Aim = {}): Promise<void> {
  const before = d.basket.cart;
  const isNew = (i: Item) => i.dish !== null && (i.change === "add" || i.change === "swap" || ((i.change === "set" || i.change === "more") && linesFor(d, i.dish).length === 0));
  const edits = r.items.filter((i) => !isNew(i) && !(i.change === "swap" || (i.change === "add" && i.quantity === null)));
  const wanted = r.items.filter(isNew);
  const unnamed = r.items.find((i) => i.dish === null && (i.change === "swap" || i.change === "add" || i.change === "more"));

  let open: Open = false;
  // "Two of something mild" is a search with a count, and "two more" an edit.
  const isSearch = r.cuisine !== null || r.best !== null || r.compared !== null || r.restaurant !== null || aim.useDefault || (aim.stated?.size ?? 0) > 0;
  const searching = wanted.length === 0 && isSearch && !edits.some((e) => e.change === "remove" || e.change === "set" || e.change === "fewer");
  if (!searching) for (const e of edits) open = (await edit(d, e)) || open;
  if (wanted.length > 1 && !aim.asking) open = (await addSeveral(d, r, wanted)) || open;
  else if (wanted.length > 0 || searching || unnamed?.change === "swap") open = (await findOne(d, r, wanted[0] ?? unnamed ?? null, aim)) || open;

  if (open) return;
  const { cart } = d.basket;
  if (cart.total > before.total && cart.items.length === before.items.length && r.items.some((i) => i.change === "swap")) d.say(phrases.costsMore(cart.total - before.total, d.language));
  if (cart.items.length > 0) await showBill(d);
}

/* ---------- changing what is in the cart ---------- */

const WITHOUT = /\b(without|bina|hold|no)\b|बिना/i;
async function edit(d: Desk, { change, dish, replaces, quantity }: Item): Promise<Open> {
  const { basket, language } = d;
  const name = dish ?? replaces;
  const lines = linesFor(d, name);
  if (lines.length === 0 && name) {
    // "Yes but without onions" is about how the dish is made.
    const isPart = change === "remove" && basket.cart.items.length > 0 && (WITHOUT.test(d.text) || !(await basket.exists(name)).dish);
    d.say(isPart ? phrases.noNotes(language) : phrases.notInCart(name, language));
    return false;
  }
  if (change === "remove" || quantity === 0) {
    // The words must name the dish. Otherwise the model may have misread them, and Genie asks.
    const named = lines.filter((l) => basket.cart.items.length === 1 || words(l.name).some((w) => w.length > 2 && d.text.toLowerCase().includes(w)));
    if (lines.length === 1 && named.length === 1) { await remove(d, [lines[0].dish_id], false); return false; }
    const doubtful = lines.length > 0 ? lines : basket.cart.items;
    d.ask({ ...phrases.removeFaults(doubtful.map((l) => l.name), language), remove: doubtful.map((l) => l.dish_id) });
    return true;
  }
  if (lines.length !== 1) {
    d.ask(phrases.whichLine((lines.length > 0 ? lines : basket.cart.items).map((l) => l.name), Math.max(1, quantity ?? 1), language));
    return true;
  }
  const [line] = lines;
  const step = quantity ?? 1;
  // "Add" without a dish and with one line in the cart is a count for that line. The lower meaning counts.
  const to = change === "more" || (change === "add" && dish !== null) ? line.quantity + step : change === "fewer" ? line.quantity - step : step;
  if (to <= 0) { await remove(d, [line.dish_id], false); return false; }
  return setCount(d, line, portions(d, to));
}

async function setCount(d: Desk, line: Desk["basket"]["cart"]["items"][number], quantity: number): Promise<Open> {
  const { basket, language } = d;
  const { restaurant_id, restaurant_name, total } = basket.cart;
  const result = await basket.change({ dish_id: line.dish_id, quantity, mode: "set" });
  if (result.ok && quantity === line.quantity) return false;
  if (result.ok) { d.say(phrases.changed(quantity, line.name, language)); return false; }
  if (isUnsafe(result)) { await showBill(d); return true; } // it is still in the cart
  return refuse(d, result, { id: line.dish_id, name: line.name, restaurant_id: restaurant_id!, restaurant_name: restaurant_name! }, quantity, total - line.line_total + line.unit_price * quantity);
}

export async function remove(d: Desk, ids: string[], bill = true) {
  const { basket, language } = d;
  const lines = basket.cart.items.filter((i) => ids.includes(i.dish_id));
  for (const line of [...lines]) if (!(await basket.remove(line.dish_id)).ok) lines.splice(lines.indexOf(line), 1);
  const isEmpty = basket.cart.items.length === 0;
  if (lines.length > 0) d.say(phrases.removed(lines.map((i) => i.name).join(" and "), isEmpty, language));
  else if (isEmpty) d.say(phrases.alreadyEmpty(language));
  if (bill && !isEmpty) await showBill(d);
}

/** Puts a dish into the cart, in the place of another one if there is one. */
export async function put(d: Desk, dish: Raise["dish"] & Partial<Pick<Option, "price" | "spice_level">>, wantedCount: number | null, instead?: string): Promise<Open> {
  const { basket, language } = d;
  const { items, restaurant_id, restaurant_name } = basket.cart;
  const only = items.length === 1 && dish.restaurant_id !== restaurant_id ? items[0] : undefined;
  const old = items.find((i) => i.dish_id === instead) ?? only;
  const quantity = portions(d, wantedCount ?? (old && old !== only ? old.quantity : 1));
  const had = items.find((i) => i.dish_id === dish.id)?.quantity ?? 0;
  const amount = (dish.price ?? 0) * (had + quantity) + basket.beside(dish.restaurant_id, old?.dish_id) - (dish.price ?? 0) * had;
  const result = old && old.dish_id !== dish.id ? await basket.swap(old.dish_id, dish, quantity) : await basket.change({ dish_id: dish.id, quantity });
  if (!result.ok) {
    // A dish that no longer fits the profile cannot be put back.
    if (old && !basket.cart.items.some((i) => i.dish_id === old.dish_id)) d.say(phrases.lost([old.name], language));
    return refuse(d, result, dish, had + quantity, amount, old?.dish_id);
  }
  d.say(phrases.added(quantity, dish.name, dish.restaurant_name, language));
  if (basket.wishes.spice === "mild" && (dish.spice_level ?? 0) >= SPICY) d.say(phrases.isSpicy({ name: dish.name, spice_level: dish.spice_level! }, language));
  if (old && old === only && instead !== old.dish_id) d.say(phrases.gaveWay(old.name, restaurant_name!, language));
  return false;
}

async function refuse(d: Desk, result: ToolOutput<"add_to_cart">, dish: Raise["dish"], quantity: number, amount: number, instead?: string): Promise<Open> {
  const { basket, language } = d;
  const { total } = basket.wishes;
  if (result.reason === "over_max_total" && amount > 0 && total !== null && amount > total) {
    d.say(phrases.overLimit(amount, total, language));
    askToChange(d, { total: amount }, { raise: { dish, quantity, amount, each: false, replaces: instead } });
    return true;
  }
  d.say(phrases.refused(result, dish.name, total, language));
  const options = await basket.alternatives(result, (o) => allowedBy(basket.wishes, o) && basket.canTake(o, quantity, instead));
  if (options.length > 0) offer(d, options, quantity, instead);
  return options.length > 0;
}

function offer(d: Desk, dishes: Option[], quantity: number, replaces?: string) {
  const { cart } = d.basket;
  if (!replaces && cart.items.length === 1 && dishes.some((o) => o.restaurant_id !== cart.restaurant_id)) d.say(phrases.willReplace(cart.items[0].name, cart.restaurant_name!, d.language));
  d.write({ type: "data-options", data: { dishes, quantity, ...(replaces && { replaces }) } });
}

/** The user agreed to the limit that Genie proposed for this dish. */
export async function takeRaised(d: Desk, { dish, quantity, replaces }: Raise): Promise<void> {
  const line = d.basket.cart.items.find((i) => i.dish_id === dish.id);
  const open = line ? await setCount(d, line, quantity) : await put(d, dish, quantity, replaces);
  if (!open) await showBill(d);
}

/* ---------- finding a dish ---------- */

async function findOne(d: Desk, wanted: Request, item: Item | null, { asking = false, act = false, useDefault = false, stated = new Set(), previous = null }: Aim): Promise<Open> {
  const { basket, language, user } = d;
  const { cart, wishes } = basket;
  const only = cart.items.length === 1 ? cart.items[0] : undefined;
  let dish = item?.dish ?? null;
  // "Something else": of the same kind as before, and none of what is on show.
  const isOther = item?.change === "swap" && dish === null && !wanted.cuisine && !wanted.restaurant && !wanted.best && !wanted.compared;
  const r = isOther && previous ? { ...wanted, cuisine: previous.cuisine, restaurant: previous.restaurant } : wanted;
  const onShow = isOther ? (d.offer?.dishes ?? []).map((o) => baseName(o.name)) : [];

  /* ----- what it takes the place of ----- */
  const comparesCart = r.compared !== null && !d.offer;
  let replaced = item?.change === "swap" ? linesFor(d, item.replaces)[0] ?? only : comparesCart ? linesFor(d, item?.replaces ?? dish)[0] ?? only : r.best !== null && dish === null && !d.offer && !asking ? only : undefined;
  if (asking) replaced = undefined;
  if (replaced && dish && r.compared && nameHas(replaced.name, dish)) dish = null; // "something less spicy than the dosa" names the old dish
  if (dish && r.compared && d.offer?.dishes.some((o) => nameHas(o.name, dish!))) dish = null; // so does "something cheaper than that curry"
  // "The cheapest one" and "something cheaper" are about the dish from before.
  const again = dish === null && r.cuisine === null && (r.best !== null || r.compared === "cheaper" || r.compared === "dearer") && !(asking && !r.compared) ? previous?.items.find((i) => i.dish)?.dish ?? null : null;

  if (dish) {
    const food = foodInName(wishes.foods, dish);
    if (food) { d.say(phrases.askedToLeaveOut(dish, food, language)); return false; }
  }
  const asked = item?.quantity ?? replaced?.quantity ?? (d.asked?.quantity ?? null);
  let quantity = Math.min(MAX_QUANTITY, Math.max(1, asked ?? 1));

  /* ----- what fits ----- */
  const oldSpice = replaced && r.compared?.endsWith("spicy") ? (await basket.menu(cart.restaurant_id!)).result.dishes?.find((o) => o.id === replaced.dish_id)?.spice_level
    : r.compared?.endsWith("spicy") && d.offer ? (r.compared === "less_spicy" ? Math.max(...d.offer.dishes.map((o) => o.spice_level)) : Math.min(...d.offer.dishes.map((o) => o.spice_level))) : undefined;
  const prices = replaced ? [replaced.unit_price] : d.offer?.dishes.map((o) => o.price) ?? [];
  const below = r.compared === "cheaper" && prices.length > 0 ? Math.min(...prices) - 1 : Infinity;
  const above = r.compared === "dearer" && prices.length > 0 ? Math.max(...prices) + 1 : 0;
  const differs = replaced !== undefined && !r.best && (r.compared === null || r.compared.endsWith("spicy"));
  const suitsUser = (o: Option) => allowedBy(wishes, o) && !onShow.includes(baseName(o.name)) && !(differs && baseName(o.name) === baseName(replaced!.name)) && o.price >= above
    && (oldSpice === undefined || (r.compared === "less_spicy" ? o.spice_level < oldSpice : o.spice_level > oldSpice));
  const inTime = (o: Option) => wishes.minutes === null || o.eta_minutes <= wishes.minutes;
  const affordable = (o: Option) => o.price <= below && (wishes.each === null || o.price <= wishes.each) && (wishes.total === null || basket.beside(o.restaurant_id, replaced?.dish_id) + o.price * quantity <= wishes.total);

  const mild = (dish === null || stated.has("spice")) && oldSpice === undefined ? wishes.spice : null;
  const minimum = Math.max(above, dish === null || stated.has("minimum") ? wishes.minimum ?? 0 : 0);
  const input = (query: string | null): SearchInput => ({
    ...(query && { query }), ...(r.cuisine && { cuisine: r.cuisine }), ...(r.restaurant && { restaurant_name: r.restaurant }), ...sortOf(r.best),
    ...(mild === "mild" && { max_spice: SPICY - 1 }), ...(mild === "spicy" && { min_spice: SPICY }), ...(minimum > 0 && { min_price: minimum }),
    ...(oldSpice !== undefined && (r.compared === "less_spicy" ? { max_spice: Math.max(0, oldSpice - 1) } : { min_spice: Math.min(5, oldSpice + 1) })),
  });
  const nearPrice = replaced && !dish && !r.best && !below.toString().match(/^\d/) && !above ? replaced.unit_price : undefined;
  const search = (query: string | null, { restaurant, cheapest = false, fastest = false }: { restaurant?: string; cheapest?: boolean; fastest?: boolean } = {}) => {
    const limit = Math.min(below, wishes.each ?? Infinity, wishes.total !== null ? (wishes.total - (restaurant ? basket.beside(cart.restaurant_id!, replaced?.dish_id) : 0)) / quantity : Infinity);
    return basket.search({
      ...input(query), ...(restaurant && { restaurant_name: restaurant }), ...(cheapest && { sort: "price_low_to_high" }), ...(fastest && { sort: "delivery_time" }),
      ...(!cheapest && Number.isFinite(limit) && limit >= 1 && { max_price: Math.floor(limit) }), ...(!fastest && wishes.minutes !== null && { max_eta_minutes: wishes.minutes }),
    }, (o) => suitsUser(o) && o.price >= minimum && (cheapest || affordable(o)) && (fastest || inTime(o)), nearPrice);
  };
  /** With something in the cart, the same restaurant comes first, because a cart holds only one. */
  const look = async (query: string | null): Promise<Found> => {
    const near = cart.restaurant_name && !r.restaurant && !asking && !r.best && !(replaced && only) ? await search(query, { restaurant: cart.restaurant_name }) : null;
    return near?.exact ? near : search(query);
  };

  let found = again ? await look(again) : await look(dish);
  if (again && found.exact) dish = again; else if (again) found = await look(null);
  // A count from an earlier message gives way to a fresh request that it does not fit.
  if (found.dishes.length === 0 && wishes.total !== null && quantity > 1 && item?.quantity == null && !replaced) {
    const many = quantity;
    quantity = 1;
    const single = await look(dish);
    if (single.dishes.length > 0) { found = single; d.say(phrases.onlyOne(many, wishes.total, language)); } else quantity = many;
  }

  /* ----- saying what was found ----- */
  const { match } = found;
  if (r.restaurant && match && !match.exact) d.say(match.name || match.requested_is_closed ? phrases.pickedRestaurant(match.requested, match.name, match.requested_is_closed, language) : phrases.noSuchRestaurant(r.restaurant, language));
  if (found.elsewhere && !asking) { d.say(phrases.oneRestaurant(cart.restaurant_name!, language)); return true; }
  if (found.exact) {
    const [first] = found.dishes;
    // A card says which dish would go. A plain "add" must not push it out.
    const pushesOut = only !== undefined && !replaced && first.restaurant_id !== cart.restaurant_id && !useDefault;
    // What takes the place of the user's own choice is theirs to choose. Everything else has a safe default: a bill still needs a yes.
    const picks = useDefault || (act && dish === null && !r.best && !r.compared && !replaced && item?.change !== "swap");
    if (!asking && !pushesOut && (dish !== null || picks || r.best !== null)) {
      const open = await put(d, first, quantity === 1 && asked === null ? null : asked !== null && asked > MAX_QUANTITY ? asked : quantity, replaced?.dish_id);
      if (!open && picks) d.say(phrases.yourPick(language));
      return open;
    }
    if (asking && r.best) d.say(phrases.best(r.best, first, language)); else if (!asking || dish === null) d.say(phrases.hereAreOptions(true, language));
    offer(d, found.dishes, quantity, replaced?.dish_id);
    return true;
  }
  if (isOther && found.dishes.length === 0) { d.say(phrases.nothingElse(language)); return false; }
  if (r.compared && found.dishes.length === 0) { d.say(phrases.nothingMore(r.compared, language)); return false; }

  if (dish) await sayWhyNot(d, dish, found);
  else if (r.restaurant && match?.exact && found.relaxed.some((f) => f === "restaurant_name" || f === "cuisine")) d.say(phrases.notThere(r.restaurant, language));
  else if (r.cuisine && found.relaxed.includes("cuisine")) d.say(phrases.none(r.cuisine === "Desserts" ? "desserts" : `${r.cuisine} food`, user.city, language));

  if (found.dishes.length === 0 && (wishes.total !== null || wishes.each !== null)) {
    const lowest = (await search(dish, { cheapest: true })).dishes[0];
    if (lowest && !affordable(lowest)) {
      const total = basket.beside(lowest.restaurant_id, replaced?.dish_id) + lowest.price * quantity;
      const change = { ...(wishes.total !== null && total > wishes.total && { total }), ...(wishes.each !== null && lowest.price > wishes.each && { each: lowest.price }) };
      d.say(phrases.tooDear(lowest.name, lowest.price, quantity, total, change.total ? wishes.total! : wishes.each!, language));
      askToChange(d, change, { raise: { dish: lowest, quantity, amount: change.total ?? change.each!, each: change.total === undefined, replaces: replaced?.dish_id }, request: { ...r, items: item ? [{ ...item, quantity }] : [] } });
      return true;
    }
  }
  if (found.dishes.length === 0 && wishes.minutes !== null) {
    const fastest = await search(dish, { fastest: true });
    if (fastest.dishes.length > 0) { d.say(phrases.tooSlow(wishes.minutes, language)); offer(d, fastest.dishes, quantity, replaced?.dish_id); return true; }
  }
  if (found.dishes.length === 0) { d.say(phrases.nothingFits(language)); return true; }
  d.say(phrases.hereAreOptions(false, language));
  offer(d, found.dishes, quantity, replaced?.dish_id);
  return true;
}

const DROPPED: Record<string, [string, string]> = {
  cuisine: ["that cuisine", "us cuisine"], spice: ["that spice level", "utni mirch"], restaurant_name: ["that restaurant", "us restaurant"],
  max_eta_minutes: ["that delivery time", "utne time"], max_price: ["that price limit", "us budget"], min_price: ["that minimum price", "us daam"], min_rating: ["that rating", "us rating"],
};
/** Why a dish that was named is not on offer. The reasons come from the server or from the record, never from the model. */
export async function sayWhyNot(d: Desk, dish: string, found: Pick<Found, "unavailable" | "relaxed" | "dishes">): Promise<void> {
  const { basket, language } = d;
  const { wishes } = basket;
  let reasons = found.unavailable;
  // The server knows the profile. A wish from this chat can be the true reason, although some other place with the dish is closed.
  if (reasons.length === 0 || (reasons.every((x) => x.reason === "restaurant_closed") && (wishes.avoid.length > 0 || wishes.diet !== null))) {
    const real = await basket.exists(dish);
    reasons = real.dish ? [] : real.unavailable.length > 0 ? real.unavailable : reasons;
    if (real.dish) {
      const { name, allergens } = real.dish;
      const avoided = allergens.filter((a) => wishes.avoid.includes(a));
      if (avoided.length > 0) reasons = [{ dish: baseName(name), reason: "allergen", because: avoided.join(", ") }];
      else if (!dietAllows(wishes.diet, real.dish)) reasons = [{ dish: baseName(name), reason: "diet", because: wishes.diet === "veg" ? "vegetarian" : wishes.diet! }];
      else {
        const missing = found.relaxed.flatMap((f) => (DROPPED[f] ? [DROPPED[f][language === "english" ? 0 : 1]] : []));
        // Without a dropped filter the limit is the reason, and the price is said next.
        return missing.length > 0 && !found.relaxed.includes("max_price") ? d.say(phrases.couldNotMatch(`${dish}, ${missing.join(", ")}`, language)) : undefined;
      }
    }
  }
  // If nothing at all fits, the price or the time is said with the next question.
  const about = reasons.filter((x) => found.dishes.length > 0 || (x.reason !== "too_dear" && x.reason !== "too_slow"));
  if (about.length > 0) d.say(phrases.unavailable(about[0], language)); else if (reasons.length === 0) d.say(phrases.none(dish, d.user.city, language));
}

/** Several dishes in one message: the restaurant that has the most of them, because one order holds one restaurant. */
async function addSeveral(d: Desk, r: Request, wanted: Item[]): Promise<Open> {
  const { basket, language } = d;
  const { cart, wishes } = basket;
  const found: { item: Item; dishes: Option[] }[] = [];
  for (const item of wanted) {
    const dish = item.dish!;
    const food = foodInName(wishes.foods, dish);
    if (food) { d.say(phrases.askedToLeaveOut(dish, food, language)); continue; }
    const suits = (o: Option) => allowedBy(wishes, o) && (wishes.each === null || o.price <= wishes.each);
    const near = cart.restaurant_name ? await basket.search({ query: dish, restaurant_name: cart.restaurant_name }, suits) : null;
    const result = near?.exact ? near : await basket.search({ query: dish, ...(r.restaurant && { restaurant_name: r.restaurant }), ...(wishes.each !== null && { max_price: wishes.each }) }, suits);
    if (result.exact) found.push({ item, dishes: result.all }); else await sayWhyNot(d, dish, result);
  }
  if (found.length === 0) return false;
  const places = [...new Set(found.flatMap((f) => f.dishes.map((o) => o.restaurant_id)))];
  const at = (place: string) => found.map((f) => f.dishes.filter((o) => o.restaurant_id === place));
  const cost = (place: string) => at(place).reduce((sum, list, i) => sum + (list.length > 0 ? Math.min(...list.map((o) => o.price)) * (found[i].item.quantity ?? 1) : 0), basket.beside(place));
  const score = (place: string) => at(place).filter((list) => list.length > 0).length + (cart.restaurant_id === place ? 100 : 0) + (wishes.total !== null && cost(place) > wishes.total ? -50 : 0);
  const best = places.reduce((a, b) => (score(b) > score(a) ? b : a));
  const tight = wishes.total !== null;
  let open = false;
  for (const [i, list] of at(best).entries()) {
    const { item } = found[i];
    const choice = tight ? list.toSorted((a, b) => a.price - b.price)[0] : list[0];
    const old = item.change === "swap" ? linesFor(d, item.replaces)[0]?.dish_id : undefined;
    // "Idli sambar" read as two dishes finds the same one twice.
    if (choice && item.quantity === null && at(best).slice(0, i).some((earlier, j) => found[j].item.quantity === null && earlier[0]?.id === choice.id)) continue;
    if (choice) open = (await put(d, choice, item.quantity, old)) || open;
    else d.say(phrases.notHere(item.dish!, found.flatMap((f) => f.dishes).find((o) => o.restaurant_id === best)!.restaurant_name, language));
  }
  return open;
}

/* ---------- choosing a card, and the usual ---------- */

const cardSentence = (o: Option) => `I'll have the ${o.name} from ${o.restaurant_name}`;
/** The words of a card's button. They need no model. */
export const cardPressed = (offered: GenieData["options"] | null, text: string) => offered?.dishes.find((o) => isSame(cardSentence(o), text)) ?? null;

/** The shown dish that the user picked: by position, by name, by "the cheapest one", or by agreeing, which means the top one. */
export function chosenCard(offered: GenieData["options"] | null, r: Reading, text: string, topNamed = false): Option | null {
  if (offered && isPlainYes(text)) return offered.dishes[0] ?? null;
  if (!offered || !["order", "edit_cart", "confirm"].includes(r.intent) || r.items.length > 1 || r.compared !== null) return null;
  const { dishes } = offered;
  if (r.pick !== null) return dishes[r.pick - 1] ?? null;
  const dish = r.items[0]?.dish;
  if (dish) return dishes.find((o) => isSame(o.name, dish)) ?? dishes.find((o) => isSame(baseName(o.name), baseName(dish))) ?? null;
  if (r.best) {
    const by = { cheapest: (o: Option) => o.price, dearest: (o: Option) => -o.price, top_rated: (o: Option) => -o.rating, fastest: (o: Option) => o.eta_minutes }[r.best];
    return dishes.reduce((a, b) => (by(b) < by(a) ? b : a));
  }
  if (r.cuisine !== null || r.restaurant !== null) return null;
  // "Get one" means the only dish on show, or the one that Genie has just named as the cheapest.
  return r.intent === "confirm" || ((dishes.length === 1 || topNamed) && r.items[0]?.change === "add") ? dishes[0] : null;
}

export async function addUsual(d: Desk, orders: PastOrder[], quantity: number | null): Promise<void> {
  const { basket, language } = d;
  const key = (o: PastOrder) => o.items.map((i) => i.dish_id).sort().join();
  const times = (o: PastOrder) => orders.filter((p) => key(p) === key(o)).length;
  const usual = orders.reduce((best, o) => (times(o) > times(best) ? o : best)); // newest first, so a tie keeps the newest
  // Facts come from today's menu, not from the old order.
  const menu = (await basket.menu(usual.restaurant_id)).result.dishes ?? [];
  const refused: string[] = [];
  let changed = false;
  for (const item of usual.items) {
    const dish = menu.find((o) => o.id === item.dish_id);
    if (dish && !allowedBy(basket.wishes, dish)) { refused.push(phrases.notUsual(item.name, language)); continue; }
    const result = await basket.change({ dish_id: item.dish_id, quantity: quantity !== null && usual.items.length === 1 ? portions(d, quantity) : item.quantity });
    changed ||= result.ok;
    if (!result.ok) refused.push(result.reason === "over_max_total" ? phrases.noRoom(item.name, basket.wishes.total!, language) : phrases.refused(result, item.name, basket.wishes.total, language));
  }
  if (changed) d.say(refused.length > 0 ? phrases.usualPart(usual.restaurant_name, language) : phrases.usual(usual.restaurant_name, language));
  for (const sentence of refused) d.say(sentence);
  if (basket.cart.items.length > 0) await showBill(d);
}
