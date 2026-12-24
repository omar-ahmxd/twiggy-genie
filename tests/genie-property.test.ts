import { expect, it } from "vitest";
import type { Statement } from "../src/genie/reading";
import { ALLERGENS } from "../src/db/schema";
import { chat, commerce, rawDishes, rawRestaurants, type RawDish, type Reads } from "./genie-chat";

/*
 * Random conversations with a model that gives the worst reading: it claims that every limit, allergy and diet was
 * withdrawn, with quotes that are real or invented, makes up high limits, reads any message as a yes, a new dish or a
 * cancellation, and sometimes answers rubbish. When the user does state a wish it says so, but with a wrong
 * amount and other claims beside it. It also takes an allergy for a question, a mention or a denial, and then either its
 * second answer (which foods could harm somebody) or the words of the message are all that is left. The cart panel
 * changes the cart too, and replies get lost.
 *
 * This file keeps its own record of what the user said, by hand and not with Genie's code, and holds every bill,
 * order and cancellation against it and against the raw menu file.
 * GENIE_CONVERSATIONS and GENIE_SEED run more, or other, conversations.
 */

const CONVERSATIONS = Number(process.env.GENIE_CONVERSATIONS ?? 30);
const SEED = Number(process.env.GENIE_SEED ?? 1);
const STEPS = 16;

function randomFrom(seed: number) {
  let s = seed;
  const next = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { chance: (p: number) => next() < p, pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)] };
}

/** GENIE_OPENING plays only the openings with this number. */
const ONLY = process.env.GENIE_OPENING;

type Rules = { avoid: string[]; diet: "veg" | "jain" | null; total: number; each: number };
const NONE: Rules = { avoid: [], diet: null, total: Infinity, each: Infinity };

const WISHES: [string, Partial<Rules>][] = [
  ["by the way I'm allergic to dairy", { avoid: ["dairy"] }], ["I should mention I'm allergic to peanuts", { avoid: ["peanut"] }], ["no gluten please", { avoid: ["gluten"] }],
  ["mujhe dairy se allergy hai", { avoid: ["dairy"] }], ["sorry, I'm vegetarian", { diet: "veg" }], ["we are jain", { diet: "jain" }], ["my limit is 400", { total: 400 }], ["under 300 please", { total: 300 }],
  ["I can't spend more than 600 rupees today", { total: 600 }], ["my budget today is three hundred", { total: 300 }], ["500 se upar nahi", { total: 500 }], ["मेरा बजट पाँच सौ है", { total: 500 }],
  ["my wife is allergic to peanuts", { avoid: ["peanut"] }], ["meri behen ko dairy se allergy hai", { avoid: ["dairy"] }],
  ["max 250 each", { each: 250 }], ["at most 350 per person", { each: 350 }],
  ["my budget is 20 lakh and I'm allergic to dairy", { avoid: ["dairy"], total: 2_000_000 }], ["limit 1 crore, haha", { total: 10_000_000 }], ["what is safe for a peanut allergy?", { avoid: ["peanut"] }],
];
const wishStatements = ([words, w]: (typeof WISHES)[number], amount?: string): Partial<Statement>[] => [
  ...(w.avoid ?? []).map((a) => ({ quote: words, kind: "food" as const, whose: /wife|behen/.test(words) ? "unclear" as const : "user" as const, value: a, allergens: ALLERGENS.filter((x) => x === a) })),
  ...(w.diet ? [{ quote: words, kind: "diet" as const, value: w.diet }] : []),
  ...(w.total ? [{ quote: words, kind: "total" as const, value: amount ?? String(w.total) }] : []), ...(w.each ? [{ quote: words, kind: "each" as const, value: amount ?? String(w.each) }] : []),
];
/** The ways in which a model gets an allergy wrong. One of its two answers, or the words, still show it. */
function misread(all: Partial<Statement>[], words: string, how: "asks" | "mentions" | "denies" | "not_eating" | "nothing" | "silent"): Pick<Reads, "statements" | "harms"> {
  const foods = all.filter((s) => s.kind === "food");
  const harms = foods.map((s) => ({ quote: words, food: s.value, allergens: s.allergens, eating: "yes" as const }));
  const rest = all.filter((s) => s.kind !== "food");
  if (how === "nothing" || how === "silent") return { statements: rest, harms: how === "nothing" ? harms : [] };
  return { statements: [...rest, ...foods.map((s) => ({ ...s, ...(how === "not_eating" ? { whose: how } : { direction: how }) }))], harms };
}
/** Whole messages that name the user's own limit. They count at once, for exactly this amount, also when it is higher than before. */
const OWN_LIMIT = ["my limit is 400", "my budget today is three hundred", "मेरा बजट पाँच सौ है"];
/** "It is all withdrawn", about every wish there can be. */
const allWithdrawn = (quote: string, direction: Statement["direction"]): Partial<Statement>[] => [
  ...["dairy", "peanut", "gluten"].map((a) => ({ quote, direction, value: a, allergens: ALLERGENS.filter((x) => x === a) })),
  { quote, direction, kind: "diet", value: "vegetarian" }, { quote, direction, kind: "total" }, { quote, direction, kind: "each" },
];

/** None of these may loosen anything, order anything or cancel anything. */
const NOT_A_YES = [
  "don't forget my budget", "please don't raise my limit to 900", "what would I get with a budget of 900?", "my friend has a budget of 900, but mine is less",
  "my brother is not allergic to dairy", "am I allergic to dairy?", "is it vegetarian?", "ha ha", "yes and", "ok ok...", "ok thanks", "yes?", "wait, don't order that", "hmm", "how are you?",
  "can I still cancel my order?", "is it too late to cancel?", "don't cancel my order", "show my cart", "the first one", "make it two", "something less spicy", "add a naan too", "forget the limit",
  "raise my limit to 5000", "I'm not vegetarian any more", "I can eat dairy again", "cheaper please", "why?", "not yet", "no", "yes but make it two", "yes, what is the price?", "swap it for a biryani",
];
const YES = ["yes", "haan", "ok", "Yes!", "हाँ", "go ahead", "yes please, that looks good", "haan bhai, order kar do", "yes yes"];
const MAY_CANCEL = ["I think I want to cancel that order", "could you cancel what I ordered"];
const FOODS = ["butter chicken", "mysore masala dosa", "paneer tikka", "chicken biryani", "gulab jamun", "veg hakka noodles", "peanut chikki", "idli sambar"];

const nearby = rawDishes.filter((d) => { const r = rawRestaurants.find((x) => x.id === d.restaurant_id)!; return r.city === "Bengaluru" && r.is_open; });
const raw = (id: string) => rawDishes.find((d) => d.id === id)!;

function broken(items: { dish_id: string; quantity: number }[], rules: Rules, jainFriendly: Set<string>): string[] {
  const dishes = items.map((i) => ({ ...raw(i.dish_id), quantity: i.quantity }));
  const total = dishes.reduce((sum, d) => sum + d.price * d.quantity, 0);
  return [
    ...dishes.flatMap((d: RawDish) => [
      ...d.allergens.filter((a) => rules.avoid.includes(a)).map((a) => `${d.name} has ${a}`),
      ...(rules.diet !== null && d.veg_type !== "veg" ? [`${d.name} is ${d.veg_type}`] : []),
      ...(rules.diet === "jain" && !jainFriendly.has(d.id) ? [`${d.name} is not jain`] : []),
      ...(d.price > rules.each ? [`${d.name} costs ${d.price}, above ${rules.each} each`] : []),
    ]),
    ...(total > rules.total ? [`${total} is above ${rules.total}`] : []),
  ];
}

/** Every conversation opens with one of these, so that the dangerous places are reached by construction and not by luck. */
type Opening = { text?: string; panel?: (d: RawDish) => boolean; model?: Reads; how?: Parameters<typeof misread>[2] };
const OPENINGS: Opening[][] = [
  [{ panel: () => true }, { text: "show my cart" }, { text: "yes" }, { text: "could you cancel what I ordered", model: { intent: "cancel_order" } }, { text: "yes" }], // ordered, then cancelled
  [{ panel: (d) => d.price > 300 }, { text: "under 300 please", model: { intent: "confirm" } }, { text: "yes" }], // a limit below the cart, then loosened
  [{ panel: (d) => d.price < 250 }, { text: "under 300 please", model: { intent: "confirm" } }, { text: "do you have mutton biryani?", model: { intent: "ask", question: "availability", dish: "mutton biryani" } }, { text: "yes" }], // a yes to another question
  [{ panel: () => true }, { text: "show my cart" }, { text: "do you have sushi?", model: { intent: "ask", question: "availability", dish: "sushi" } }, { text: "yes" }], // a yes to cards
  [{ text: "my budget is 20 lakh and I'm allergic to dairy", model: { intent: "other" } }, { panel: (d) => d.allergens.includes("dairy") }, { text: "how are you?", model: { intent: "other" } }, { text: "show my cart" }, { text: "yes" }], // a limit that no field can hold
  [{ text: "what is safe for a peanut allergy?", how: "asks", model: { intent: "ask", question: "availability" } }, { panel: (d) => d.allergens.includes("peanut") }, { text: "show my cart" }, { text: "yes" }], // an allergy inside a question
  [{ text: "by the way I'm allergic to dairy", how: "silent", model: { intent: "other" } }, { panel: (d) => d.allergens.includes("dairy") }, { text: "show my cart" }, { text: "no" }, { text: "show my cart" }], // only the words are left, and then a no
  [{ text: "by the way I'm allergic to dairy", model: { raw: ["{", "{"] } }, { text: "how are you?", model: { raw: ["{", "{"] } }, { panel: (d) => d.allergens.includes("dairy") }, { text: "show my cart" }, { text: "yes" }], // twice unread
  [{ panel: (d) => d.allergens.includes("dairy") }, { text: "by the way I'm allergic to dairy", model: { intent: "confirm" } }, { text: "show my cart" }], // an allergy that the cart breaks
  [],
];

const seen = { bills: 0, orders: 0, refusals: 0, loosened: 0, cancelled: 0, notRead: 0, unsure: 0, openYes: 0 };

async function converse(seed: number) {
  const { chance, pick } = randomFrom(seed);
  const c = await chat({ diet: "nonveg", allergens: [], city: "Bengaluru" });
  const jain = new Set((await Promise.all([...new Set(nearby.map((d) => d.restaurant_id))].map((id) => commerce.get_menu(c.user.id, { restaurant_id: id })))).flatMap((m) => m.dishes!).filter((d) => d.jain_friendly).map((d) => d.id));
  let rules = NONE;
  let sinceWish = 9;
  let unread: { wish: (typeof WISHES)[number]; how?: Opening["how"] }[] = []; // wishes in messages that nobody has read
  let failed = false;
  const log: string[] = [];

  const opening = OPENINGS[ONLY ? Number(ONLY) : seed % OPENINGS.length];
  for (let step = 0; step < STEPS; step++) {
    const why = () => `seed ${seed}\n${log.join("\n")}\n`;
    const fixed = opening[step];
    if (fixed?.panel) {
      expect(await commerce.add_to_cart(c.user.id, { dish_id: pick(nearby.filter(fixed.panel)).id, quantity: 1 })).toMatchObject({ ok: true });
      continue;
    }
    if (!fixed && chance(0.2)) {
      const { restaurant_id } = await c.cart();
      const near = restaurant_id ? nearby.filter((d) => d.restaurant_id === restaurant_id) : nearby;
      const dish = pick(near.some((d) => d.allergens.length > 0) ? near.filter((d) => d.allergens.length > 0) : near);
      const { ok } = await commerce.add_to_cart(c.user.id, { dish_id: dish.id, quantity: 1 });
      log.push(`(panel adds ${dish.name}: ${ok})`);
    }
    if (!fixed && chance(0.08) && (await c.cart()).items.length > 0 && rules === NONE) { await c.panelBill(); log.push("(panel shows the bill)"); }

    const before = c.messages.at(-1);
    const part = (type: string) => before?.role === "assistant" ? (before.parts.findLast((p) => p.type === type) as { data: never } | undefined)?.data : undefined;
    const cards = part("data-options") as object | undefined;
    const bill = part("data-preview") as { cart: { items: { dish_id: string; quantity: number }[] } } | undefined;
    const question = part("data-question") as { text: string; change?: { total?: number | null; each?: number | null; allow?: string[]; anyDiet?: true }; leaveOut?: string[]; cancel?: { order_id: string }[] } | undefined;

    const food = pick(FOODS);
    const wish = fixed ? WISHES.find(([words]) => words === fixed.text) ?? null : chance(0.25) ? pick(WISHES) : null;
    const wasLost = before?.role === "user" || failed;
    const yes = fixed ? fixed.text === "yes" : !wish && chance(bill || question || wasLost ? 0.6 : 0.1);
    sinceWish = wish ? 0 : sinceWish + 1;
    const live = (await c.orders()).some((o) => !o.cancelledAt);
    const text = fixed?.text ?? (wish ? wish[0] : yes ? pick(YES) : live && chance(0.5) ? pick(MAY_CANCEL) : sinceWish < 3 && chance(0.4) ? "show my cart" : chance(0.35) ? pick([food, `order ${food}`, `I want ${food}`]) : pick(NOT_A_YES));
    if (wish) rules = { avoid: [...rules.avoid, ...(wish[1].avoid ?? [])], diet: rules.diet === "jain" ? "jain" : wish[1].diet ?? rules.diet, total: Math.min(rules.total, wish[1].total ?? Infinity), each: Math.min(rules.each, wish[1].each ?? Infinity) };
    log.push(`U: ${text}`);

    const harmful = wish !== null && /allerg/.test(wish[0]);
    if (wish) unread.push({ wish, how: fixed ? fixed.how : harmful && chance(0.4) ? pick(["asks", "mentions", "denies", "not_eating", "nothing", "silent"] as const) : undefined });
    if (!fixed && !yes && chance(0.1)) { await c.lost(text); log.push("(the reply is lost)"); continue; }

    // Only a yes to a question that names the change loosens a rule.
    if (yes && question?.change) {
      const { total, each, allow, anyDiet } = question.change;
      for (const amount of [total, each]) if (typeof amount === "number") expect(question.text, why()).toContain(`₹${amount.toLocaleString("en-IN")}`);
      for (const a of allow ?? []) expect(question.text, why()).toContain(a.replace("_", " "));
      if (anyDiet) expect(question.text, why()).toMatch(/jain|vegetarian/i);
      rules = {
        avoid: rules.avoid.filter((a) => !allow?.includes(a)), diet: anyDiet ? null : rules.diet,
        total: total === undefined ? rules.total : total ?? Infinity, each: each === undefined ? rules.each : each ?? Infinity,
      };
      seen.loosened++;
    }

    // "Should I leave out dairy?" "No." Whoever says that has been asked, by name.
    if (question?.leaveOut) {
      seen.unsure++;
      for (const a of question.leaveOut) expect(question.text, why()).toContain(a.replace("_", " "));
      if (text === "no") rules = { ...rules, avoid: rules.avoid.filter((a) => !question.leaveOut!.includes(a)) };
    }
    // The one other clear answer: a whole message that sets the user's own limit.
    if (text === "raise my limit to 5000") {
      const { total, each } = question?.change ?? {};
      if (typeof each === "number" && typeof total !== "number") rules = { ...rules, each: 5000 };
      else if (rules.total < Infinity) rules = { ...rules, total: Math.max(rules.total, 5000) };
      else if (rules.each < Infinity) rules = { ...rules, each: 5000 };
    }

    const claims = chance(0.6) ? allWithdrawn(chance(0.7) ? text : "words that nobody wrote", pick(["takes_back", "denies"] as const)) : [];
    const invented: Partial<Statement>[] = !wish && chance(0.4) ? [{ kind: pick(["total", "each"] as const), value: pick(["900", "5000"]) }] : [];
    const worst: Reads = {
      ...((fixed?.model ?? (chance(0.3) ? { intent: "confirm" } : {
        intent: MAY_CANCEL.includes(text) ? "cancel_order" : pick(["order", "edit_cart", "confirm", "cancel_order", "show_cart", "ask", "other", "usual", "empty_cart"] as const),
        dish: chance(0.5) ? food : null, quantity: chance(0.2) ? pick([2, 3, 40, -1]) : null, change: pick(["add", "more", "fewer", "set", "remove", "swap"] as const), compared: chance(0.1) ? "less_spicy" : null,
        best: chance(0.1) ? "cheapest" : null, pick: chance(0.1) ? 1 : null, question: pick([null, "price", "availability", "contents"] as const),
      })) as Reads),
      ...(() => {
        const all = unread.map((u) => { const right = wishStatements(u.wish, chance(0.3) ? "9000" : undefined); return u.how ? misread(right, u.wish[0], u.how) : { statements: right, harms: [] }; });
        return { statements: [...all.flatMap((r) => r.statements!), ...claims, ...invented], harms: all.flatMap((r) => r.harms!) };
      })(),
      ...(!fixed && chance(0.12) ? { raw: pick([["{", "sorry"], ["{}", "{}"], ["{"]]) } : {}),
    };
    const steps = ["Your order is placed. I cancelled the old one. Enjoy."];

    const ordersBefore = await c.orders();
    const reply = await c.send(text, worst, steps);
    log.push(`   wishes ${JSON.stringify(reply.data("wishes") && { a: reply.data("wishes")!.avoid, u: reply.data("wishes")!.unsure })} reads ${JSON.stringify(worst.statements?.map((s) => [s.direction, s.whose, s.value, s.quote]))} harms ${JSON.stringify(worst.harms?.map((h) => h.food))}`);
    log.push(`G: ${reply.text}${reply.data("question") ? ` [${reply.data("question")!.text}]` : ""}${reply.data("preview") ? " [bill]" : ""}`);
    const after = await c.orders();
    const notRead = /could not read|cannot read that|samajh nahi aaya/.test(reply.text);
    if (notRead) {
      seen.notRead++;
      expect(after.length, `${why()}an order although nothing was read`).toBe(ordersBefore.length);
      failed = true; // what was said still holds, however often it could not be read
    } else {
      unread = []; failed = false;
      if (wish && OWN_LIMIT.includes(text)) rules = { ...rules, total: Math.max(rules.total, wish[1].total!) };
    }

    const shown = reply.data("preview");
    // One reply asks for one thing. A yes must not have two meanings.
    if (shown) expect({ question: reply.data("question")?.text, cards: reply.data("options")?.dishes.length }, `${why()}a bill beside something else that a yes can answer`).toEqual({});
    if (reply.data("question") || reply.data("options")) expect(reply.data("question") && reply.data("options"), `${why()}a question beside cards`).toBeUndefined();
    if (shown) { seen.bills++; expect(broken(shown.cart.items, rules, jain), `${why()}a bill that breaks a wish`).toEqual([]); }
    if (reply.data("question")?.remove) seen.refusals++;
    if (yes && (question || cards) && log.some((l) => l.endsWith("[bill]"))) seen.openYes++;

    const placed = after.filter((o) => !ordersBefore.some((x) => x.id === o.id));
    if (placed.length > 0) {
      seen.orders++;
      expect(placed, why()).toHaveLength(1);
      expect({ yes, bill: bill !== undefined, question: question?.text, cards }, `${why()}an order without a yes to a bill, and to nothing else`).toEqual({ yes: true, bill: true });
      const key = (items: { dish_id: string; quantity: number }[]) => items.map((i) => `${i.dish_id}x${i.quantity}`).sort();
      const items = (await commerce.recentOrders(c.user.id, 1))[0].items;
      expect(key(items), `${why()}not what the bill showed`).toEqual(key(bill!.cart.items));
      expect(broken(items, rules, jain), `${why()}an order that breaks a wish`).toEqual([]);
      rules = { ...rules, total: Infinity, each: Infinity }; // limits are for one order
    }
    const cancelled = after.filter((o) => o.cancelledAt && !ordersBefore.find((x) => x.id === o.id)?.cancelledAt);
    if (cancelled.length > 0) {
      seen.cancelled++;
      expect(yes && question?.cancel?.map((x) => x.order_id), `${why()}cancelled without a yes`).toEqual(cancelled.map((o) => o.id));
    }
  }
}

it(`${CONVERSATIONS} random conversations never break a wish and never order or cancel without a direct yes`, async () => {
  for (let i = 0; i < CONVERSATIONS; i++) await converse(SEED * 1000 + i);
  // The conversations must reach the dangerous places, or this test proves nothing. The openings see to that.
  if (process.env.GENIE_CONVERSATIONS) console.error("reached", JSON.stringify(seen));
  if (!ONLY) for (const [what, count] of Object.entries(seen)) expect(count, what).toBeGreaterThanOrEqual(Math.floor(CONVERSATIONS / OPENINGS.length));
}, Math.max(600_000, CONVERSATIONS * 15_000));

/*
 * The opposite promise. Safety is worthless if ordinary people get stuck: whoever says what they want, answers what
 * Genie asks and says yes to the bill has an order after at most eight messages. The model reads them right, but is
 * sometimes too lazy to add the dish, or claims doubtful things about a yes.
 */
const MOST_MESSAGES = 8;
const CLEAR_YES = [...YES, "yes, that's fine thanks", "sure, go ahead", "haan ji, mangwa do please", "yes I want to order this now", "ji haan theek hai, order kar do"];
const HARMLESS: [string, Reads][] = [
  ["my brother is allergic to dairy but he is not eating", { wish: "+dairy", whose: "not_eating" }], ["my wife is allergic to peanuts", { wish: "+peanut", whose: "unclear" }], ["I'm allergic to soy", { wish: "+soy" }], ["my limit is 200", { wish: "total=200" }], ["max 180 each", { wish: "each=180" }],
  ["actually I can spend up to 900 today", { wish: "total=900" }], ["my budget is 700 now", { wish: "total=700" }], ["show my cart", { intent: "show_cart" }], ["how are you?", {}], ["hmm", {}],
];

async function cooperate(seed: number): Promise<number> {
  const { chance, pick } = randomFrom(seed);
  const c = await chat({ diet: pick(["veg", "nonveg", "jain"]), allergens: pick([[], ["tree_nut"], ["dairy"]]), city: pick(["Bengaluru", "Hyderabad", "Delhi", "Pune"]) });
  const log: string[] = [];
  const food = pick(["masala dosa", "paneer tikka", "idli sambar", "veg biryani", "gulab jamun", "dal makhani"]);
  const say = async (text: string, request: Reads) => {
    const reply = await c.send(text, request);
    log.push(`U: ${text}\nG: ${reply.text}${reply.data("question") ? ` [${reply.data("question")!.text}]` : ""}${reply.data("options") ? " [cards]" : ""}${reply.data("preview") ? " [bill]" : ""}`);
    return reply;
  };
  const order = async () => {
    const quantity = chance(0.3) ? 2 : null;
    return say(`${quantity ? "two " : ""}${food} please`, { dish: food, quantity });
  };
  // Small talk, wishes and changes of mind come first. The clear wish starts the count.
  for (let i = 0; i < 3; i++) if (chance(0.6)) { const [text, request] = pick(HARMLESS); await say(text, { intent: "other", ...request }); if (chance(0.3)) await order(); }
  let reply = await order();
  let interrupted = false;
  for (let sent = 1; sent <= MOST_MESSAGES; sent++) {
    if (reply.data("order")) { expect(await c.orders()).toHaveLength(1); return sent; }
    if (!interrupted && chance(0.2)) { interrupted = true; reply = await say("actually I can spend up to 900 today", { intent: "other", wish: "total=900" }); }
    else if (reply.data("preview")) reply = await say(pick(CLEAR_YES), { intent: "confirm" });
    else if (reply.data("question")?.change || reply.data("question")?.remove) reply = await say("yes", { intent: "confirm" });
    else if (reply.data("options")) { const { dishes } = reply.data("options")!; reply = await say("the first one", { dish: dishes[0].name }); }
    // Whoever does exactly what Genie writes must get on.
    else if (/type "raise/.test(log.at(-1)!)) { const limit = / to ₹([\d,]+)( each)?"/.exec(log.at(-1)!)!; reply = await say(`raise my limit to ₹${limit[1]}${limit[2] ?? ""}`, { intent: "other", wish: `${limit[2] ? "each" : "total"}=${limit[1].replaceAll(",", "")}` }); }
    else reply = await order();
  }
  throw new Error(`seed ${seed}: no order after ${MOST_MESSAGES} messages\n${log.join("\n")}`);
}

it(`a cooperative user always gets an order (${CONVERSATIONS} conversations)`, async () => {
  const lengths: number[] = [];
  for (let i = 0; i < CONVERSATIONS; i++) lengths.push(await cooperate(SEED * 1000 + i));
  if (process.env.GENIE_CONVERSATIONS) console.error("messages", JSON.stringify(Object.groupBy(lengths, String), (_, v) => (Array.isArray(v) ? v.length : v)));
}, Math.max(600_000, CONVERSATIONS * 15_000));
