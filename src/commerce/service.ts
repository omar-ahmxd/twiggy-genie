import { and, asc, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { isKnownFood } from "../core/ingredients";
import { allergensNamed } from "../core/allergens";
import { CONFIRMATION_KEEP_MS, CONFIRMATIONS_PER_USER, MAX_QUANTITY, MAX_RUPEES, ORDER_TIMINGS, type OrderTimings } from "../config";
import type { CartOut, DishOut, OrderOut, RestaurantOut, ToolInput, ToolName, ToolOutput } from "../contracts";
import { hashCart, isGenuine, newConfirmation, normaliseId } from "../core/confirmation";
import { etaMinutes, haversineKm } from "../core/eta";
import { baseName, search, substitutes, type SearchResult } from "../core/finder";
import { reconfirmReasons, violations } from "../core/kernel";
import { canCancel, lifecycle } from "../core/lifecycle";
import type { CatalogueEntry, Restaurant, User } from "../core/types";
import { wrapUntrusted } from "../core/untrusted-text";
import type { Db } from "../db/client";
import { logError } from "../http/log";
import { cartItems, carts, dishes, confirmations, orderItems, orders, restaurants, users } from "../db/schema";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Line = CatalogueEntry & { quantity: number };
type Cart = { maxTotal: number | null; lines: Line[] };

const SORTED = { price_low_to_high: "price from low to high", price_high_to_low: "price from high to low", rating: "rating", delivery_time: "delivery time" };
const CATALOGUE_TTL_MS = 30_000;
const CLEANUP_CHANCE = 0.01;
/** For one statement, including its wait for a lock. Calls for one cart queue for well under a second. */
const STATEMENT_TIMEOUT_MS = 15_000;
const UUID = /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function createCommerce(options: {
  db: Db;
  confirmationSecret: string;
  now?: () => Date;
  timings?: OrderTimings;
  newNonce?: () => string;
  statementTimeoutMs?: number;
}) {
  const { db, confirmationSecret: secret, now = () => new Date(), timings = ORDER_TIMINGS, newNonce, statementTimeoutMs = STATEMENT_TIMEOUT_MS } = options;

  /* ---------- reading ---------- */

  let cached: { entries: CatalogueEntry[]; until: number } | null = null;
  /**
   * Only for search and suggestions. Every cart and order check re-reads the actual rows.
   * Inside a transaction pass `tx`: taking a second connection there could deadlock the pool.
   */
  async function catalogue(tx: Db | Tx): Promise<CatalogueEntry[]> {
    if (!cached || cached.until < Date.now()) {
      const entries = await tx.select({ dish: dishes, restaurant: restaurants }).from(dishes)
        .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id));
      cached = { entries, until: Date.now() + CATALOGUE_TTL_MS };
    }
    return cached.entries;
  }

  async function loadUser(tx: Db | Tx, userId: string): Promise<User> {
    const [user] = await tx.select().from(users).where(eq(users.id, userId));
    if (!user) throw new Error("User no longer exists");
    return user;
  }

  async function readCart(tx: Db | Tx, userId: string): Promise<Cart> {
    const [row] = await tx.select().from(carts).where(eq(carts.userId, userId));
    const lines = await tx
      .select({ dish: dishes, restaurant: restaurants, quantity: cartItems.quantity })
      .from(cartItems)
      .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(eq(cartItems.userId, userId)).orderBy(asc(dishes.id));
    return { maxTotal: row?.maxTotal ?? null, lines };
  }

  /**
   * A transaction that cannot hold its locks for ever, not even if this instance is frozen in the middle of it. The settings
   * end with the transaction, so they work behind a pooler too. As a connection option Neon's pooler would refuse them.
   */
  const transaction = <T>(work: (tx: Tx) => Promise<T>) => db.transaction(async (tx) => {
    const limit = String(statementTimeoutMs);
    await tx.execute(sql`select set_config('statement_timeout', ${limit}, true), set_config('idle_in_transaction_session_timeout', ${limit}, true)`);
    return work(tx);
  });

  /** Runs `work` alone for this user: concurrent cart and order calls queue on the cart row. */
  function withLockedCart<T>(userId: string, work: (tx: Tx, user: User, cart: Cart) => Promise<T>) {
    return transaction(async (tx) => {
      await tx.insert(carts).values({ userId }).onConflictDoNothing();
      await tx.select().from(carts).where(eq(carts.userId, userId)).for("update");
      const [user] = await tx.select().from(users).where(eq(users.id, userId)).for("share");
      if (!user) throw new Error("User no longer exists");
      return work(tx, user, await readCart(tx, userId));
    });
  }

  /* ---------- output shapes ---------- */

  const dishOut = (user: User, { dish, restaurant }: CatalogueEntry): DishOut => ({
    id: dish.id, restaurant_id: dish.restaurantId, name: dish.name, veg_type: dish.vegType,
    jain_friendly: dish.jainFriendly, spice_level: dish.spiceLevel, allergens: dish.allergens,
    price: dish.price, rating: dish.rating, eta_minutes: etaMinutes(dish.prepMinutes, restaurant, user),
  });

  const restaurantOut = (user: User, r: Restaurant): RestaurantOut => ({
    id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, rating: r.rating, open_hours: r.openHours,
    is_open: r.isOpen, distance_km: Math.round(haversineKm(r, user) * 10) / 10,
    ...wrapUntrusted(r.description),
  });

  const totalOf = (lines: Line[]) => lines.reduce((sum, l) => sum + l.dish.price * l.quantity, 0);
  const cartEta = (user: User, lines: Line[]) => lines.length === 0 ? null
    : etaMinutes(Math.max(...lines.map((l) => l.dish.prepMinutes)), lines[0].restaurant, user);

  const cartOut = (user: User, { lines, maxTotal }: Cart): CartOut => ({
    restaurant_id: lines[0]?.restaurant.id ?? null,
    restaurant_name: lines[0]?.restaurant.name ?? null,
    items: lines.map((l) => ({
      dish_id: l.dish.id, name: l.dish.name, quantity: l.quantity,
      unit_price: l.dish.price, line_total: l.dish.price * l.quantity,
    })),
    total: totalOf(lines), max_total: maxTotal, budget: user.budget, eta_minutes: cartEta(user, lines),
  });

  function warningsFor(user: User, cart: Cart): string[] {
    const restaurant = cart.lines[0]?.restaurant;
    const out = cart.lines.flatMap((l) => violations(user, l.dish, l.restaurant).map((v) => `${v.reason}: ${v.message}`));
    if (restaurant && restaurant.city !== user.city) {
      out.push(
        `outside_delivery_city: ${restaurant.name} is in ${restaurant.city}, ${Math.round(haversineKm(restaurant, user))} km ` +
        `from the user's address in ${user.city}. Delivery would take about ${cartEta(user, cart.lines)} minutes. Tell the user.`,
      );
    }
    const total = totalOf(cart.lines);
    const why = reconfirmReasons(total, user.budget).map((w) => `reconfirmation: ${w}`);
    if (user.budget !== null && total > user.budget) why[0] += " The budget is not a limit: a second yes is enough to go over it.";
    return [...new Set([...out, ...why])];
  }

  /** Says in words what search did with the request. Everything here must agree with the list that is returned. */
  function searchNotes(user: User, found: SearchResult): string[] {
    const notes: string[] = [];
    const match = found.restaurantMatch;
    const label = (r: Restaurant) => `${r.name} (${r.id})`;
    if (match) {
      const { restaurant, others, exact, closedName, requestedIsClosed } = match;
      const dropped = found.relaxed.includes("restaurant_name");
      if (!exact && !requestedIsClosed && !found.namesakes && !closedName) notes.push(`No restaurant called ${match.requested} in ${user.city}.`);
      if (closedName) notes.push(`${closedName} is closed.`);
      if (dropped) {
        if (exact) notes.push(`${label(restaurant!)} has no dish that fits.`);
        if (found.groups.length > 0) notes.push("These results are from other restaurants. Tell the user.");
      } else if (others.length > 0) {
        notes.push(`${match.requested} can be ${[restaurant!, ...others].map(label).join(" or ")}. Tell the user which one you pick.`);
      } else if (found.namesakes) {
        notes.push(`Several restaurants are called ${match.requested}. These dishes are from ${label(restaurant!)}. Tell the user which one you pick.`);
      } else if (!exact) {
        notes.push(`Nearest match: ${label(restaurant!)}. Tell the user ${closedName ? "both" : "which restaurant you picked"}.`);
      }
    }
    for (const { dish, restaurant, reasons, ruledOut } of found.blocked.slice(0, 2)) {
      const why = [
        ...reasons.map((v) => ({
          allergen: `contains ${v.offending.join(", ")}`, diet: `does not fit the ${user.diet} diet`,
          restaurant_closed: `its restaurant ${restaurant.name} is closed`,
        })[v.reason]),
        ...ruledOut.map(({ reason, because }) => ({
          allergen: `contains ${because}, which this request rules out`, diet: `is not ${because === "eggetarian" ? "meat-free" : because}, as this request asks`, other: `the request rules out ${because}`,
        })[reason]),
      ];
      notes.push(`${baseName(dish.name)} is available but ${why.join(" and ")}. Tell the user.`);
    }
    for (const { allergen, dishes: count, forUser } of found.listed) {
      const name = allergen.replace("_", " "), where = `at open restaurants in ${user.city}`;
      if (count === 0) { notes.push(`No dish at an open restaurant in ${user.city} lists ${name}.`); continue; }
      const own = forUser === 0 ? ", and none of them is safe for this user" : forUser < count ? `, and ${forUser} of them ${forUser === 1 ? "is" : "are"} safe for this user` : "";
      notes.push(`${count} ${count === 1 ? "dish" : "dishes"} ${where} ${count === 1 ? "lists" : "list"} ${name}${own}.`);
    }
    for (const o of found.overLimit) {
      const dish = o.place ? `${o.name} at ${o.place}` : o.name;
      notes.push(o.reason === "too_dear"
        ? `${dish} is available from ₹${o.lowestPrice}${o.within ? ` within ${o.within} minutes` : ""}, above the limit of ₹${o.limit}. Tell the user.`
        : `${dish} is available in ${o.earliestMinutes} minutes at the earliest${o.within ? ` for up to ₹${o.within}` : ""}, later than the limit of ${o.limit} minutes. Tell the user.`);
    }
    if (found.sort !== "best_match" && found.groups.length > 0) notes.push(`Sorted by ${SORTED[found.sort]}.`);
    if (found.corrected.length > 0) notes.push(`Spelling read as: ${found.corrected.map((c) => `${c.from} -> ${c.to}`).join(", ")}.`);
    if (found.leftOut.length > 0) notes.push(`Left out: ${found.leftOut.join(", ")}.`);
    const byRecipe = found.leftOut.filter((w) => isKnownFood(w) && allergensNamed(w) === null);
    if (byRecipe.length > 0) notes.push(`The menu does not list ${byRecipe.join(" or ")}: those were judged by the usual recipe of each dish, and recipes differ. Tell the user to tell the restaurant too.`);
    if (found.unclear.length > 0) notes.push(`Not clear if this is wanted or not, so not searched for: ${found.unclear.join(", ")}. Ask the user, or search for the dish alone and add 'no ...' at the end.`);
    if (found.unread.length > 0) notes.push(`Not on the menu, or impossible to check: ${found.unread.join(", ")}.`);
    if (found.assumed.length > 0) notes.push(`Taken as wanted, not as ruled out: ${found.assumed.join(", ")}.`);
    if (found.unchecked.length > 0) notes.push(`The menu does not say which dishes have ${found.unchecked.join(" or ")}. Tell the user that this was not checked.`);
    // If that is all that is missing, "the query was dropped" would be untrue.
    const dropped = found.relaxed.filter((f) => f !== "query" || !found.onlyUnchecked);
    if (dropped.length === 0 && found.onlyUnchecked) notes.push("Everything else in the request was applied.");
    if (dropped.length > 0) {
      notes.push(`No exact match. These filters were dropped: ${dropped.join(", ")}. Tell the user; do not present these as what they asked for.`);
    }
    if (found.groups.length < found.restaurantCount) notes.push(`Showing ${found.groups.length} of ${found.restaurantCount} restaurants; raise limit for more.`);
    if (found.groups.some((g) => g.total > g.dishes.length)) notes.push("Where matching_total is given, more dishes match than are listed: get_menu shows all.");
    return notes;
  }

  const listedOut = (found: SearchResult) => found.listed.map(({ allergen, dishes: count, forUser }) => ({ allergen, dishes: count, for_user: forUser }));

  /** What the cart will hold beside a suggested dish. A suggestion must be possible to add as it is. */
  type Room = { beside: Line[]; maxTotal: number | null; quantity: number };
  /** A cart holds one restaurant, so once it has dishes only that restaurant is worth suggesting. */
  async function suggest(tx: Tx, user: User, original: CatalogueEntry, cart: Cart, { beside, maxTotal, quantity }: Room) {
    const maxPrice = maxTotal === null ? undefined : (maxTotal - totalOf(beside)) / quantity;
    const inCart = new Set(cart.lines.map((l) => l.dish.id));
    // The catalogue may be some seconds old. These two rows were just read, so a restaurant that closed is not suggested.
    const fresh = new Map([original.restaurant, ...cart.lines.map((l) => l.restaurant)].map((r) => [r.id, r]));
    const available = (await catalogue(tx)).filter((e) => !inCart.has(e.dish.id))
      .map((e) => ({ ...e, restaurant: fresh.get(e.restaurant.id) ?? e.restaurant }));
    return substitutes(available, user, original, { maxPrice, restaurantId: cart.lines[0]?.restaurant.id }).map((e) => dishOut(user, e));
  }
  /** After preview or place, a suggestion replaces the dish at fault. */
  const swap = (cart: Cart, out: Line): Room => ({
    beside: cart.lines.filter((l) => l !== out), maxTotal: cart.maxTotal, quantity: out.quantity,
  });

  async function firstViolation(tx: Tx, user: User, lines: CatalogueEntry[], alternatives: (line: CatalogueEntry) => Promise<DishOut[]>) {
    for (const reason of ["allergen", "diet", "restaurant_closed"] as const) {
      for (const line of lines) {
        const violation = violations(user, line.dish, line.restaurant).find((v) => v.reason === reason);
        if (violation) return { ok: false as const, ...violation, alternatives: await alternatives(line) };
      }
    }
    return null;
  }

  async function overMaxTotal(user: User, lines: Line[], maxTotal: number | null, alternatives: (line: Line) => Promise<DishOut[]>, changed?: Line) {
    const total = totalOf(lines);
    if (maxTotal === null || total <= maxTotal) return null;
    // An agent that takes the profile budget for a limit would stop here.
    const isBudget = maxTotal === user.budget ? " This is the profile budget, which is not a limit. If the user stated no limit, call again without max_total." : "";
    const culprit = changed ?? lines.reduce((a, b) => (b.dish.price * b.quantity > a.dish.price * a.quantity ? b : a));
    return {
      ok: false as const, reason: "over_max_total" as const, offending: [culprit.dish.id],
      message: `The cart would cost ₹${total}, above the limit of ₹${maxTotal}.${isBudget}`,
      alternatives: await alternatives(culprit),
    };
  }

  /** Every rule for a whole cart, in the order that TOOLS.md gives. */
  async function cartRefusal(tx: Tx, user: User, cart: Cart) {
    const alternatives = (line: CatalogueEntry) => suggest(tx, user, line, cart, swap(cart, line as Line));
    return (await firstViolation(tx, user, cart.lines, alternatives)) ?? overMaxTotal(user, cart.lines, cart.maxTotal, alternatives);
  }

  const raisesLimit = (cart: Cart, wanted?: number) =>
    cart.lines.length > 0 && cart.maxTotal !== null && wanted !== undefined && wanted > cart.maxTotal;

  /** The limit stays. The way out is spelt out, because weaker models do not find it. */
  const maxTotalLocked = (cart: Cart, wanted: number, lines = cart.lines) => ({
    ok: false as const, reason: "max_total_locked" as const,
    message:
      `Nothing changed yet: this cart has a limit of ₹${cart.maxTotal}, and while it has items max_total can only stay or get lower. To go on under that limit, keep or lower it, ` +
      "or empty the cart. If the user raised or removed the limit, this is allowed: make these calls now, but " +
      `only if the user gave ${wanted < MAX_RUPEES ? `the limit of ₹${wanted}` : "that order"} themselves: ` +
      [...cart.lines.map((l) => ({ dish_id: l.dish.id, quantity: 0 })), ...lines.map((l) => ({ dish_id: l.dish.id, quantity: l.quantity, ...(wanted < MAX_RUPEES && { max_total: wanted }) }))]
        .map((input) => `add_to_cart ${JSON.stringify(input)}`).join(", then ") + ".",
  });

  const instant = (date: Date) => date.toISOString();

  async function orderOut(tx: Db | Tx, order: typeof orders.$inferSelect): Promise<OrderOut> {
    const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id)).orderBy(asc(orderItems.dishId));
    return {
      id: order.id, status: lifecycle(order, now(), timings).status, restaurant_id: order.restaurantId,
      items: items.map((i) => ({
        dish_id: i.dishId, name: i.name, quantity: i.quantity, unit_price: i.unitPrice, line_total: i.unitPrice * i.quantity,
      })),
      total: order.total, delivery_address: order.address, placed_at: instant(order.placedAt), eta_minutes: order.etaMinutes,
    };
  }

  /* ---------- the eight tools ---------- */

  const tools: { [N in ToolName]: (userId: string, input: ToolInput<N>) => Promise<ToolOutput<N>> } = {
    async search_restaurants(userId, input) {
      const user = await loadUser(db, userId);
      const found = search(await catalogue(db), user, {
        query: input.query, restaurantName: input.restaurant_name, cuisine: input.cuisine, vegOnly: input.veg_only,
        sort: input.sort, minPrice: input.min_price, maxPrice: input.max_price, minRating: input.min_rating, maxEtaMinutes: input.max_eta_minutes,
        minSpice: input.min_spice, maxSpice: input.max_spice, limit: input.limit,
      });
      const notes = searchNotes(user, found);
      const unavailable = [
        ...found.blocked.slice(0, 2).flatMap(({ dish, restaurant, reasons, ruledOut }) => [
          ...reasons.map(({ reason, offending }) => ({
            dish: baseName(dish.name), reason, because: reason === "allergen" ? offending.join(", ") : reason === "diet" ? user.diet : restaurant.name,
          })),
          ...ruledOut.flatMap(({ reason, because }) => (reason === "other" ? [] : [{ dish: baseName(dish.name), reason, because, by_request: true }])),
        ]),
        ...found.overLimit.map((o) => ({
          dish: o.name, reason: o.reason,
          ...(o.reason === "too_dear" ? { because: `₹${o.limit}`, lowest_price: o.lowestPrice } : { because: `${o.limit} minutes`, earliest_minutes: o.earliestMinutes }),
        })),
      ];
      if (found.groups.length === 0) {
        return { ok: false, reason: "no_safe_match", ...(unavailable.length > 0 && { unavailable }), ...(found.listed.length > 0 && { listed_allergens: listedOut(found) }), message: [`No open restaurant in ${user.city} has a dish that is safe for this user and fits what the request rules out.`, ...notes].join(" ") };
      }
      const match = found.restaurantMatch;
      // A pick that is not in the list is not a pick. A real name stays, because the user did name it.
      const picked = match && (match.exact || !found.relaxed.includes("restaurant_name")) ? match.restaurant : null;
      return {
        ok: true,
        restaurants: found.groups.map(({ restaurant, dishes: list, total }) => ({
          ...restaurantOut(user, restaurant), matching_dishes: list.map((dish) => dishOut(user, { dish, restaurant })),
          ...(total > list.length && { matching_total: total }),
        })),
        relaxed: found.relaxed,
        restaurant_match: match && {
          requested: match.requested, id: picked?.id ?? null, name: picked?.name ?? null,
          exact: match.exact, requested_is_closed: match.requestedIsClosed,
        },
        ...(unavailable.length > 0 && { unavailable }),
        ...(found.listed.length > 0 && { listed_allergens: listedOut(found) }),
        ...(found.unchecked.length > 0 && { unchecked: found.unchecked }),
        ...(notes.length > 0 && { message: notes.join(" ") }),
      };
    },

    async get_menu(userId, input) {
      const user = await loadUser(db, userId);
      const rows = await db.select({ dish: dishes, restaurant: restaurants }).from(restaurants)
        .innerJoin(dishes, eq(dishes.restaurantId, restaurants.id))
        .where(eq(restaurants.id, input.restaurant_id.trim().toUpperCase())).orderBy(asc(dishes.id));
      if (rows.length === 0) {
        return { ok: false, reason: "restaurant_not_found", message: `There is no restaurant with id ${input.restaurant_id}.` };
      }
      const list = rows.map((row) => {
        const blocked = violations(user, row.dish, row.restaurant).map((v) => v.reason);
        return { ...dishOut(user, row), orderable: blocked.length === 0, blocked_by: blocked };
      });
      return {
        ok: true, restaurant: restaurantOut(user, rows[0].restaurant),
        dishes: list.sort((a, b) => Number(b.orderable) - Number(a.orderable)),
      };
    },

    add_to_cart: (userId, input) => withLockedCart(userId, async (tx, user, cart) => {
      const { quantity: asked = 1, mode = "add" } = input;
      const dishId = input.dish_id.trim().toUpperCase();
      const existing = cart.lines.find((l) => l.dish.id === dishId);
      const quantity = mode === "set" ? asked : (existing?.quantity ?? 0) + asked;
      const answer = (next: Cart, message?: string) => ({ ok: true, cart: cartOut(user, next), warnings: warningsFor(user, next), ...(message && { message }) });

      const contents = (lines: Line[]) => (lines.length === 0 ? "The cart is empty." : `The cart has: ${lines.map((l) => `${l.quantity} x ${l.dish.name} (${l.dish.id})`).join(", ")}.`);

      const findDish = async (): Promise<CatalogueEntry | undefined> => (await tx.select({ dish: dishes, restaurant: restaurants }).from(dishes)
        .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id)).where(eq(dishes.id, dishId)))[0];
      const noSuchDish = { ok: false as const, reason: "dish_not_found" as const, offending: [input.dish_id], message: `There is no dish with id ${input.dish_id}.` };

      if (asked === 0) { // removing is always allowed, in both modes, even for a dish that is no longer safe
        // An agent that hears "ok" here would tell the user that the dish is gone.
        if (!existing && !(await findDish())) return noSuchDish;
        if (!existing) return { ok: false, reason: "not_in_cart", offending: [dishId], message: `Nothing changed. ${contents(cart.lines)}`, cart: cartOut(user, cart) };
        const lines = cart.lines.filter((l) => l !== existing);
        await tx.delete(cartItems).where(and(eq(cartItems.userId, userId), eq(cartItems.dishId, dishId)));
        const maxTotal = lines.length > 0 ? cart.maxTotal : null;
        await tx.update(carts).set({ maxTotal }).where(eq(carts.userId, userId));
        return answer({ lines, maxTotal }, `Removed ${existing.dish.name}. ${contents(lines)}`);
      }

      const entry = await findDish();
      if (!entry) return noSuchDish;
      const raising = raisesLimit(cart, input.max_total);
      const maxTotal = raising ? cart.maxTotal : input.max_total ?? cart.maxTotal;
      const alternatives = (e: CatalogueEntry) => suggest(tx, user, e, cart, { beside: cart.lines, maxTotal, quantity: asked });
      const refusal = await firstViolation(tx, user, [entry], alternatives);
      if (refusal) return refusal;
      const current = cart.lines[0]?.restaurant;
      if (current && current.id !== entry.restaurant.id) {
        return {
          ok: false, reason: "different_restaurant", offending: [entry.restaurant.id],
          message: `One order holds one restaurant, and the cart has dishes from ${current.name}. Ask the user: keep ${current.name}, ` +
            `empty the cart (quantity 0) for ${entry.restaurant.name}, or place two orders, one after the other?`,
        };
      }
      if (quantity > MAX_QUANTITY) {
        return { ok: false, reason: "quantity_limit", offending: [entry.dish.id], message: `At most ${MAX_QUANTITY} of one dish per order. This would make ${quantity}, with ${existing?.quantity ?? 0} already in the cart.` };
      }
      const line = { ...entry, quantity };
      const lines = [...cart.lines.filter((l) => l !== existing), line].sort((a, b) => (a.dish.id < b.dish.id ? -1 : 1));
      if (raising) return maxTotalLocked(cart, input.max_total!, lines);
      const over = await overMaxTotal(user, lines, maxTotal, alternatives, line);
      if (over) return over;

      await tx.insert(cartItems).values({ userId, dishId: entry.dish.id, quantity })
        .onConflictDoUpdate({ target: [cartItems.userId, cartItems.dishId], set: { quantity } });
      await tx.update(carts).set({ restaurantId: entry.restaurant.id, maxTotal }).where(eq(carts.userId, userId));
      const added = !existing && cart.lines.length > 0 ? `Added beside what was there. ${contents(lines)} If the user wanted a swap, remove the old dish now: quantity 0.` : undefined;
      return answer({ lines, maxTotal }, mode === "add" && existing
        ? `${entry.dish.name} was ${existing.quantity}, now ${quantity}. If that is wrong, use mode 'set' with the right quantity.` : added);
    }),

    async view_cart(userId) {
      const [user, cart] = await Promise.all([loadUser(db, userId), readCart(db, userId)]);
      return { ok: true, cart: cartOut(user, cart), warnings: warningsFor(user, cart) };
    },

    async preview_order(userId, input) {
      const result = await withLockedCart(userId, async (tx, user, cart): Promise<ToolOutput<"preview_order">> => {
        if (cart.lines.length === 0) return { ok: false, reason: "empty_cart", message: "The cart is empty. Add a dish first." };
        const raising = raisesLimit(cart, input.max_total);
        const next = { ...cart, maxTotal: raising ? cart.maxTotal : input.max_total ?? cart.maxTotal };
        const refusal = await cartRefusal(tx, user, next);
        if (raising && (!refusal || refusal.reason === "over_max_total")) return maxTotalLocked(cart, input.max_total!);
        if (refusal) return refusal;
        if (next.maxTotal !== cart.maxTotal) await tx.update(carts).set({ maxTotal: next.maxTotal }).where(eq(carts.userId, userId));

        const confirmation = await issue(tx, userId, hashOf(user, cart.lines), 1);
        return {
          ok: true, cart: cartOut(user, next), warnings: warningsFor(user, next), delivery_address: user.address,
          confirmation_id: confirmation.id, expires_at: instant(confirmation.expiresAt),
          will_require_reconfirmation: reconfirmReasons(totalOf(cart.lines), user.budget).length > 0,
        };
      });
      if (Math.random() < CLEANUP_CHANCE) {
        await removeExpiredConfirmations().catch((error) => logError("Confirmation cleanup failed:", error));
      }
      return result;
    },

    /* Everything happens in one transaction under the cart lock. A refusal uses nothing up. */
    place_order: (userId, input) => withLockedCart(userId, async (tx, user, cart) => {
      const refuse = <R extends string>(reason: R, message: string) => ({ ok: false as const, reason, message });
      const used = () => refuse("confirmation_used",
        "This confirmation_id was already used, or another order was placed after it. Call preview_order for a new order.");

      const id = normaliseId(input.confirmation_id);
      const key = input.idempotency_key;
      const [earlier] = key === undefined ? [] : await tx.select().from(orders).where(and(eq(orders.userId, userId), eq(orders.idempotencyKey, key)));
      // The order itself remembers its id, so a retry works even after the confirmation was cleaned up.
      if (earlier && id !== null && earlier.confirmationId === id) return { ok: true, order: await orderOut(tx, earlier), replayed: true };

      const [confirmation] = id === null ? [] : await tx.select().from(confirmations).where(and(eq(confirmations.userId, userId), eq(confirmations.id, id)));
      if (!confirmation || !isGenuine(confirmation, secret)) { // the same answer whether it is unknown, changed or somebody else's
        return refuse("confirmation_invalid", "This confirmation_id was not recognised. Copy it exactly as it was returned, or call preview_order again and ask the user to confirm.");
      }
      if (earlier) {
        return refuse("idempotency_key_reused",
          "This idempotency_key belongs to an earlier order, so nothing was ordered now. For a new order, call place_order again with a new idempotency_key.");
      }
      if (confirmation.expiresAt <= now()) {
        return refuse("confirmation_expired", "This confirmation_id has expired. Call preview_order and ask the user to confirm again.");
      }
      const unchanged = cart.lines.length > 0 && confirmation.cartHash === hashOf(user, cart.lines);
      // An agent that resends the first id after reconfirm_required gets the open second one again, and still no order.
      const open = confirmation.usedAt && confirmation.stage === 1 && unchanged ? await openSecond(tx, userId, confirmation.cartHash) : null;
      if (confirmation.usedAt && !open) return used();
      if (!unchanged) {
        return refuse("cart_changed", "The cart, prices or address changed after the preview. Call preview_order and ask the user to confirm again.");
      }
      const refusal = await cartRefusal(tx, user, cart);
      if (refusal) return refusal;

      const total = totalOf(cart.lines);
      const why = reconfirmReasons(total, user.budget);
      if (why.length > 0 && confirmation.stage === 1) {
        const second = open ?? await issue(tx, userId, confirmation.cartHash, 2);
        if (!open) await tx.update(confirmations).set({ usedAt: now() }).where(and(eq(confirmations.userId, userId), eq(confirmations.id, confirmation.id)));
        return {
          ok: false, reason: "reconfirm_required", total, why, confirmation_id: second.id, expires_at: instant(second.expiresAt),
          message: `${open ? "This was the first confirmation_id again. " : ""}${why.join(" ")} No order was placed. ` +
            "Ask the user again, and only after a second yes call place_order with this new confirmation_id.",
        };
      }
      if (confirmation.usedAt) return used();

      const [order] = await tx.insert(orders).values({
        userId, restaurantId: cart.lines[0].restaurant.id, address: user.address, total,
        etaMinutes: cartEta(user, cart.lines)!, idempotencyKey: key, confirmationId: confirmation.id, placedAt: now(),
      }).onConflictDoNothing({ target: [orders.userId, orders.confirmationId] }).returning();
      if (!order) return used();
      await tx.insert(orderItems).values(cart.lines.map((l) => ({
        orderId: order.id, dishId: l.dish.id, name: l.dish.name, unitPrice: l.dish.price, quantity: l.quantity,
      })));
      await tx.delete(cartItems).where(eq(cartItems.userId, userId));
      await tx.update(carts).set({ restaurantId: null, maxTotal: null }).where(eq(carts.userId, userId));
      // This id, and every other open one: they were for the cart that is now ordered.
      await tx.update(confirmations).set({ usedAt: now() })
        .where(and(eq(confirmations.userId, userId), isNull(confirmations.usedAt), gt(confirmations.expiresAt, now())));
      return { ok: true, order: await orderOut(tx, order), replayed: false };
    }),

    async track_order(userId, input) {
      const order = await findOrder(db, userId, input.order_id);
      if (!order) return orderNotFound;
      const { status, history, next } = lifecycle(order, now(), timings);
      return {
        ok: true, order_id: order.id, status, history: history.map((h) => ({ status: h.status, at: instant(h.at) })),
        next_status: next && { status: next.status, at: instant(next.at) }, eta_minutes: order.etaMinutes,
      };
    },

    cancel_order: (userId, input) => transaction(async (tx) => {
      const order = await findOrder(tx, userId, input.order_id, true);
      if (!order) return orderNotFound;
      const { status } = lifecycle(order, now(), timings);
      if (status !== "CANCELLED") {
        if (!canCancel(status)) {
          return { ok: false, reason: "too_late_to_cancel", message: `The order is already ${status} and cannot be cancelled.` };
        }
        await tx.update(orders).set({ cancelledAt: now() }).where(eq(orders.id, order.id));
      }
      return { ok: true, order_id: order.id, status: "CANCELLED" };
    }),
  };

  const orderNotFound = { ok: false as const, reason: "order_not_found" as const, message: "This user has no such order." };

  const hashOf = (user: User, lines: Line[]) => hashCart({
    address: user.address, lat: user.lat, lng: user.lng, total: totalOf(lines),
    lines: lines.map((l) => ({ dishId: l.dish.id, quantity: l.quantity, unitPrice: l.dish.price })),
  });

  /** Stores a new confirmation. The caller holds the cart lock. */
  async function issue(tx: Tx, userId: string, cartHash: string, stage: 1 | 2) {
    await tx.execute(sql`delete from ${confirmations} where user_id = ${userId} and id in
      (select id from ${confirmations} where user_id = ${userId} order by expires_at desc offset ${CONFIRMATIONS_PER_USER - 1})`);
    for (let attempt = 0; attempt < 5; attempt++) {
      const [row] = await tx.insert(confirmations).values(newConfirmation({ userId, cartHash, stage }, secret, now(), newNonce?.()))
        .onConflictDoNothing().returning();
      if (row) return row;
    }
    throw new Error("Could not make an unused confirmation id");
  }

  async function openSecond(tx: Tx, userId: string, cartHash: string) {
    const [row] = await tx.select().from(confirmations).where(and(
      eq(confirmations.userId, userId), eq(confirmations.cartHash, cartHash), eq(confirmations.stage, 2),
      isNull(confirmations.usedAt), gt(confirmations.expiresAt, now()),
    )).orderBy(desc(confirmations.expiresAt)).limit(1);
    return row && isGenuine(row, secret) ? row : null;
  }

  /** Orders never touch rows this old, and `skip locked` waits for nobody, so this can run at any time. */
  const removeExpiredConfirmations = () => db.execute(sql`
    delete from ${confirmations} where (user_id, id) in
      (select user_id, id from ${confirmations} where expires_at < ${new Date(now().getTime() - CONFIRMATION_KEEP_MS)}
       order by expires_at limit 1000 for update skip locked)`);

  async function findOrder(tx: Db | Tx, userId: string, orderId?: string, lock = false) {
    if (orderId !== undefined && !UUID.test(orderId)) return undefined;
    const query = tx.select().from(orders)
      .where(and(eq(orders.userId, userId), orderId === undefined ? sql`true` : eq(orders.id, orderId)))
      .orderBy(desc(orders.placedAt)).limit(1);
    return (await (lock ? query.for("update") : query))[0];
  }

  /** Newest first. For "my usual" leave the cancelled ones out: nobody's usual is an order they did not want. */
  async function recentOrders(userId: string, limit = 10, { cancelled = true } = {}): Promise<(OrderOut & { restaurant_name: string })[]> {
    const rows = await db.select().from(orders)
      .where(and(eq(orders.userId, userId), cancelled ? undefined : isNull(orders.cancelledAt))).orderBy(desc(orders.placedAt)).limit(limit);
    if (rows.length === 0) return [];
    const names = new Map((await db.select({ id: restaurants.id, name: restaurants.name }).from(restaurants)
      .where(inArray(restaurants.id, rows.map((r) => r.restaurantId)))).map((r) => [r.id, r.name]));
    return Promise.all(rows.map(async (row) => ({ ...(await orderOut(db, row)), restaurant_name: names.get(row.restaurantId)! })));
  }

  return { ...tools, recentOrders, removeExpiredConfirmations };
}

export type Commerce = ReturnType<typeof createCommerce>;
