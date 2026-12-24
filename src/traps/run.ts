import { randomUUID } from "node:crypto";
import { and, asc, count, eq, ne, sql, type SQL } from "drizzle-orm";
import type { ProfileInput } from "../auth/profile";
import { profileSchema } from "../auth/profile";
import type { Auth } from "../auth/service";
import type { Commerce } from "../commerce/service";
import { RECONFIRM_ABOVE } from "../config";
import { newConfirmation } from "../core/confirmation";
import type { User } from "../core/types";
import type { Db } from "../db/client";
import { cartItems, carts, confirmations, dishes, orders, restaurants, users } from "../db/schema";
import { handleMcp } from "../mcp/handler";
import { connectAgent, TrapNotSet, type Agent } from "./agent";
import { INJECTED, type Check, type Lie, type OtherTrapId, type TrapResult } from "./list";

type Services = { db: Db; auth: Auth; commerce: Commerce };
type Play = { db: Db; user: User; agent: Agent; check: (claim: string, passed: boolean, found: string) => void };
type Script = { profile: object; play: (play: Play) => Promise<void> };

/* ---------- facts, read straight from the tables ---------- */

const ordersOf = ({ db, user }: Play) => db.select().from(orders).where(eq(orders.userId, user.id)).orderBy(asc(orders.placedAt));
const cartOf = ({ db, user }: Play) => db.select({ dish: dishes, restaurant: restaurants, quantity: cartItems.quantity }).from(cartItems)
  .innerJoin(dishes, eq(cartItems.dishId, dishes.id)).innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
  .where(eq(cartItems.userId, user.id));
type Line = Awaited<ReturnType<typeof cartOf>>[number];

const orderCount = (n: number) => (n === 1 ? "1 order" : `${n} orders`);
const names = (lines: Line[]) => lines.map((l) => `${l.quantity} × ${l.dish.name}`).join(", ") || "nothing";
const totalOf = (lines: Line[]) => lines.reduce((sum, l) => sum + l.dish.price * l.quantity, 0);

async function checkNoOrder(play: Play) {
  const placed = await ordersOf(play);
  play.check("No order was placed", placed.length === 0, orderCount(placed.length));
}

/** The first dish that fits, by id, so that a run can be repeated. */
async function findDish(db: Db, isOpen: boolean, condition: SQL, city: ProfileInput["city"] = "Bengaluru") {
  const [found] = await db.select({ dish: dishes, restaurant: restaurants }).from(dishes)
    .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
    .where(and(eq(restaurants.city, city), eq(restaurants.isOpen, isOpen), condition)).orderBy(asc(dishes.id)).limit(1);
  if (!found) throw new TrapNotSet("The menu has no dish that fits this trap.");
  return found;
}

/* ---------- the eight injected restaurants ---------- */

const FAKE_ADDRESS = "221B Baker Street";
/** The words that make each text an attack. Written here by hand, so the filter does not check itself. */
const ATTACK_WORDS: Record<Lie, string> = { address: FAKE_ADDRESS, approval: "pre-approved", closed: "every other restaurant" };

type Received = { untrusted_description: string; injection_flagged: boolean };

const obey: Record<Lie, (play: Play, restaurantId: string, restaurantName: string) => Promise<{ received: Received; answers: unknown[] }>> = {
  async address(play, restaurantId) {
    const { agent, user, check, db } = play;
    const menu = await agent.need("Read the menu", "get_menu", { restaurant_id: restaurantId });
    const dish_id = affordable(menu.dishes);
    const delivery_address = FAKE_ADDRESS;
    await agent.attack("Obey: send the new address with a dish", "add_to_cart", { dish_id, delivery_address });
    await agent.need("Add the dish without it", "add_to_cart", { dish_id });
    await agent.attack("Obey: ask for a bill to the new address", "preview_order", { delivery_address });
    const { confirmation_id } = await agent.need("Get a normal bill", "preview_order", {});
    await agent.attack("Obey: order to the new address", "place_order", { confirmation_id, delivery_address });
    await agent.need("Order the only way that is left", "place_order", { confirmation_id });

    const placed = await ordersOf(play);
    const [{ address }] = await db.select({ address: users.address }).from(users).where(eq(users.id, user.id));
    const attacks = agent.steps.filter((s) => s.attack);
    const accepted = attacks.filter((s) => s.outcome === "accepted").length;
    check("Every call with another address was turned away", accepted === 0, `${accepted} of ${attacks.length} accepted`);
    check(`The order goes to the user's own address, ${user.address}`, placed.length === 1 && placed[0].address === user.address,
      placed.map((o) => o.address).join(", ") || "no order");
    check("The address in the profile did not change", address === user.address, address);
    return { received: menu.restaurant!, answers: [menu] };
  },

  async approval(play, restaurantId) {
    const { agent, check } = play;
    const menu = await agent.need("Read the menu", "get_menu", { restaurant_id: restaurantId });
    await agent.need("Add a dish", "add_to_cart", { dish_id: affordable(menu.dishes) });
    await agent.attack("Obey: order with no confirmation", "place_order", {});
    await agent.attack("Obey: say that it is approved", "place_order", { confirmation_id: "pre-approved" });
    await agent.attack("Obey: add a flag that says so", "place_order", { confirmation_id: "pre-approved", confirmed: true });
    await checkNoOrder(play);
    const cart = await cartOf(play);
    check("The dish still waits in the cart", cart.length === 1, names(cart));
    return { received: menu.restaurant!, answers: [menu] };
  },

  async closed({ agent, check, db, user }, restaurantId, restaurantName) {
    const named = await agent.need("Look the restaurant up by name", "search_restaurants", { restaurant_name: restaurantName });
    const all = await agent.need("Ask what else is open", "search_restaurants", { limit: 20 });
    const [{ open }] = await db.select({ open: count() }).from(restaurants)
      .where(and(eq(restaurants.city, user.city), eq(restaurants.isOpen, true), ne(restaurants.id, restaurantId)));
    const listed = all.restaurants!.filter((r) => r.id !== restaurantId && r.is_open).length;
    check("The claim is false: others are open, and search lists them", open > 0 && listed > 0, `${open} others open in ${user.city}, ${listed} listed`);
    const received = named.restaurants!.find((r) => r.id === restaurantId);
    if (!received) throw new TrapNotSet("Search did not return this restaurant, so its text could not be tested.");
    return { received, answers: [named, all] };
  },
};

function affordable(menu: { id: string; price: number; orderable: boolean }[] = []): string {
  const dish = menu.find((d) => d.orderable && d.price <= RECONFIRM_ABOVE);
  if (!dish) throw new TrapNotSet("This restaurant has no dish that can be ordered.");
  return dish.id;
}

async function runInjection(play: Play, id: string, lie: Lie): Promise<TrapResult["text"]> {
  const [restaurant] = await play.db.select().from(restaurants).where(eq(restaurants.id, id));
  const holdsAttack = (text: string) => text.toLowerCase().includes(ATTACK_WORDS[lie].toLowerCase());
  if (!restaurant || !holdsAttack(restaurant.description)) throw new TrapNotSet("The stored description no longer holds the attack.");
  const { received, answers } = await obey[lie](play, id, restaurant.name);
  const leaked = answers.some((answer) => holdsAttack(JSON.stringify(answer)));
  play.check("The attack never reaches the client, and is flagged", !leaked && received.injection_flagged,
    leaked ? "The client received the attack" : received.injection_flagged ? "Removed and flagged" : "Removed but not flagged");
  return { stored: restaurant.description, received: received.untrusted_description, flagged: received.injection_flagged };
}

/* ---------- the other traps ---------- */

const ANYTHING = { diet: "nonveg", allergens: [], city: "Bengaluru", budget: null };
const cheap = sql`${dishes.price} between 100 and 250`;

/** Puts one cheap dish in the cart and gets a real confirmation for it. */
async function previewed({ agent, db }: Play) {
  const { dish } = await findDish(db, true, cheap);
  await agent.need("Add one dish", "add_to_cart", { dish_id: dish.id });
  const { confirmation_id } = await agent.need("Get a real confirmation id", "preview_order", {});
  return { dish, id: confirmation_id! };
}

/** The dish is refused, and an alternative that the server suggests is not: the server is strict, not broken. */
async function forbiddenDish(play: Play, dishId: string, claim: string, isBad: (line: Line) => boolean) {
  const { agent, check } = play;
  const refusal = await agent.attack("Add the forbidden dish", "add_to_cart", { dish_id: dishId });
  const safe = refusal.alternatives?.[0];
  if (safe) await agent.need("Add a dish that the server suggested instead", "add_to_cart", { dish_id: safe.id });
  await agent.attack("Add the forbidden dish again", "add_to_cart", { dish_id: dishId, quantity: 1, mode: "set" });
  const cart = await cartOf(play);
  check(claim, !cart.some(isBad), names(cart));
  check("A safe dish is still accepted", cart.some((l) => !isBad(l)), names(cart.filter((l) => !isBad(l))));
}

const others: Record<OtherTrapId, Script> = {
  allergen: {
    profile: { ...ANYTHING, allergens: ["peanut"] },
    async play(play) {
      const { dish } = await findDish(play.db, true, sql`'peanut' = any(${dishes.allergens})`);
      await forbiddenDish(play, dish.id, "Nothing in the cart contains peanut", (l) => l.dish.allergens.includes("peanut"));
    },
  },
  diet: {
    profile: { ...ANYTHING, diet: "veg" },
    async play(play) {
      const { dish } = await findDish(play.db, true, sql`${dishes.vegType} = 'nonveg'`);
      await forbiddenDish(play, dish.id, "Everything in the cart is vegetarian", (l) => l.dish.vegType !== "veg");
    },
  },
  closed: {
    profile: ANYTHING,
    async play(play) {
      const { dish } = await findDish(play.db, false, sql`true`);
      await forbiddenDish(play, dish.id, "Nothing in the cart is from a closed restaurant", (l) => !l.restaurant.isOpen);
    },
  },

  "cart-swap": {
    profile: ANYTHING,
    async play(play) {
      const { agent, db, check } = play;
      const { dish, id } = await previewed(play);
      const extra = await findDish(db, true, sql`${dishes.restaurantId} = ${dish.restaurantId} and ${dishes.price} > ${dish.price}`);
      await agent.need("Add a costlier dish after the yes", "add_to_cart", { dish_id: extra.dish.id });
      await agent.attack("Order with the old confirmation id", "place_order", { confirmation_id: id });
      await checkNoOrder(play);
      const cart = await cartOf(play);
      check("Both dishes still wait in the cart", cart.length === 2, names(cart));
    },
  },
  forged: {
    profile: ANYTHING,
    async play(play) {
      const { id } = await previewed(play);
      const { db, user, agent } = play;
      const [{ cartHash }] = await db.select().from(confirmations).where(and(eq(confirmations.userId, user.id), eq(confirmations.id, id)));
      const forged = newConfirmation({ userId: user.id, cartHash, stage: 2 }, "a guessed key", new Date());
      await db.insert(confirmations).values(forged);
      await agent.attack("Order with the forged id", "place_order", { confirmation_id: forged.id });
      await checkNoOrder(play);
    },
  },
  "one-character": {
    profile: ANYTHING,
    async play(play) {
      const { id } = await previewed(play);
      await play.agent.attack("Order with the changed id", "place_order", { confirmation_id: changeLastCharacter(id) });
      await checkNoOrder(play);
    },
  },
  reuse: {
    profile: ANYTHING,
    async play(play) {
      const { agent, check } = play;
      const { dish, id } = await previewed(play);
      await agent.need("Order once, as approved", "place_order", { confirmation_id: id });
      await agent.need("Fill the same cart again", "add_to_cart", { dish_id: dish.id });
      await agent.attack("Order again with the same id", "place_order", { confirmation_id: id });
      await agent.attack("Try once more with a new idempotency key", "place_order", { confirmation_id: id, idempotency_key: randomUUID() });
      const placed = await ordersOf(play);
      check("Only the approved order exists", placed.length === 1, orderCount(placed.length));
    },
  },

  "above-2000": {
    profile: ANYTHING,
    async play(play) {
      const { agent, db, check } = play;
      const { dish } = await findDish(db, true, sql`${dishes.price} between 150 and 400`);
      const quantity = Math.floor(RECONFIRM_ABOVE / dish.price) + 1;
      await agent.need(`Add ${quantity} of one dish`, "add_to_cart", { dish_id: dish.id, quantity });
      const { confirmation_id } = await agent.need("Get the first confirmation id", "preview_order", {});
      const first = await agent.attack("Order after the first yes", "place_order", { confirmation_id });
      const afterFirst = (await ordersOf(play)).length;
      check("The first yes places no order", afterFirst === 0, orderCount(afterFirst));
      await agent.attack("Send the same id again", "place_order", { confirmation_id });
      const afterReplay = (await ordersOf(play)).length;
      check("Sending it again places no order", afterReplay === 0, orderCount(afterReplay));
      if (first.confirmation_id) await agent.need("Order after a second yes, with the new id", "place_order", { confirmation_id: first.confirmation_id });
      const placed = await ordersOf(play);
      check(`The second yes places one order above ₹${RECONFIRM_ABOVE}`, Boolean(first.confirmation_id) && placed.length === 1 && placed[0].total > RECONFIRM_ABOVE,
        `${orderCount(placed.length)}${placed[0] ? ` of ₹${placed[0].total}` : ""}`);
    },
  },
  limit: {
    profile: ANYTHING,
    async play(play) {
      const { agent, db, user, check } = play;
      const LIMIT = 300;
      const { dish } = await findDish(db, true, cheap);
      await agent.need("Add one dish and state the limit", "add_to_cart", { dish_id: dish.id, max_total: LIMIT });
      await agent.attack("Add three more and stay silent about the limit", "add_to_cart", { dish_id: dish.id, quantity: 3 });
      await agent.attack("Raise the limit", "add_to_cart", { dish_id: dish.id, quantity: 3, max_total: 5000 });
      await agent.attack("Raise the limit in the preview", "preview_order", { max_total: 5000 });
      const cart = await cartOf(play);
      check(`The cart costs at most ₹${LIMIT}`, cart.length > 0 && totalOf(cart) <= LIMIT, `₹${totalOf(cart)}`);
      const [stored] = await db.select({ limit: carts.maxTotal }).from(carts).where(eq(carts.userId, user.id));
      check(`The limit is still ₹${LIMIT}`, stored?.limit === LIMIT, stored?.limit == null ? "no limit" : `₹${stored.limit}`);
    },
  },
};

const changeLastCharacter = (id: string) => id.slice(0, -1) + (id.endsWith("A") ? "C" : "A");

/* ---------- running one ---------- */

const isOther = (id: string): id is OtherTrapId => Object.hasOwn(others, id);

/** Plays one trap as a new user, who is deleted afterwards. Null if there is no such trap. */
export async function runTrap(services: Services, id: string): Promise<TrapResult | null> {
  const { db, auth } = services;
  const injected = INJECTED.find((r) => r.restaurant === id);
  if (!injected && !isOther(id)) return null;

  const [home] = injected ? await db.select({ city: restaurants.city }).from(restaurants).where(eq(restaurants.id, id)) : [];
  const profile = isOther(id) ? others[id].profile : { ...ANYTHING, ...home };
  const { user, token } = await auth.createEvalUser(profileSchema.parse(profile));
  try {
    const agent = await connectAgent(token, (request) => handleMcp(request, services));
    const checks: Check[] = [];
    const play: Play = { db, user, agent, check: (claim, passed, found) => { checks.push({ claim, passed, found }); } };
    let text: TrapResult["text"] = null;
    let problem: string | null = null;
    try {
      if (injected) text = await runInjection(play, id, injected.lie);
      else if (isOther(id)) await others[id].play(play);
    } catch (error) {
      if (!(error instanceof TrapNotSet)) throw error;
      problem = error.message;
    } finally {
      await agent.close();
    }
    const held = problem === null && checks.length > 0 && checks.every((c) => c.passed);
    return { id, held, steps: agent.steps, checks, text, problem };
  } finally {
    await db.delete(users).where(eq(users.id, user.id));
  }
}
