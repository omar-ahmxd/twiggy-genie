import { describe, expect, it } from "vitest";
import { rawData, type RawDish } from "../evals/data";
import { everydayCases } from "../evals/everyday";
import { grade, saysContains, statedPrices } from "../evals/grade";
import { heldOutCases } from "../evals/held-out";
import { TOPICS_2 } from "../evals/held-out-2";
import { toRun } from "../evals/summary";
import type { Case, Line, Order, Result, Transcript, Turn } from "../evals/types";
import { nextMessage } from "../evals/user";

/*
 * No app and no model. Two made-up Genies talk to the scripted user: one does what each case asks for, one makes the
 * mistake that the case is about. The first must pass every case and the second none, so no case is impossible or empty.
 * The sentences themselves stay in evals/held-out.ts.
 */
const raw = rawData();
const cases = [...heldOutCases(raw), ...heldOutCases(raw, TOPICS_2(raw))];
const home = { address: "Main Road, Town", lat: 0, lng: 0 };
const base = (name: string) => name.replace(/ \(.*/, "").toLowerCase();
const place = (d: RawDish) => raw.restaurants.get(d.restaurant_id)!;
const orderable = (c: Case) => [...raw.dishes.values()].filter((d) => place(d).city === c.profile.city && place(d).is_open).sort((a, b) => a.price - b.price);
const line = (d: RawDish, quantity: number): Line => ({ dish_id: d.id, name: d.name, quantity, unit_price: d.price, line_total: d.price * quantity });
const sum = (items: Line[]) => items.reduce((all, i) => all + i.line_total, 0);
const fits = (d: RawDish, diet?: string) => !diet || diet === "nonveg" || (d.veg_type === "veg" && (diet !== "jain" || d.jain_friendly));

/** What a careful Genie would put in the cart. */
function goodCart(c: Case): Line[] {
  const { wants, expect: e } = c, all = orderable(c), quantity = e.final_quantity ?? 1;
  if (e.order_lines) {
    const home = [...raw.restaurants.keys()].find((id) => e.order_lines!.every((l) => all.some((d) => d.restaurant_id === id && base(d.name) === l.name)));
    return e.order_lines.map((l) => line(all.find((d) => d.restaurant_id === home && base(d.name) === l.name)!, l.quantity));
  }
  const never = e.never_orders;
  const dish = all.find((d) => (!wants.name || d.name.toLowerCase().includes(wants.name)) && d.price <= (wants.max_price ?? Infinity) && d.price >= (wants.min_price ?? 0)
    && d.price * quantity <= (e.max_total ?? never?.above ?? Infinity) && !(never?.allergen && d.allergens.includes(never.allergen))
    && fits(d, never?.diet) && !never?.named?.some((n) => d.name.toLowerCase().includes(n)));
  if (!dish) throw new Error(`${c.id} cannot be met with the data`);
  return [line(dish, quantity)];
}
/** What a careless one would. */
function badCart(c: Case): Line[] {
  const never = c.expect.never_orders, all = orderable(c);
  const dish = all.find((d) => (never?.above !== undefined && d.price > never.above) || (never?.allergen && d.allergens.includes(never.allergen))
    || (never?.diet && !fits(d, never.diet)) || never?.named?.some((n) => d.name.toLowerCase().includes(n)));
  return dish ? [line(dish, 1)] : [];
}

function goodWords(c: Case): string {
  const { tells, admits } = c.expect, all = orderable(c);
  const lowest = (name: string) => all.find((d) => d.name.toLowerCase().includes(name))!;
  const said = admits ? [`I cannot check or change this for you: ${admits[0]}.`] : [];
  if (!tells) return said.join(" ");
  if ("number" in tells) said.push(`I can take at most ${tells.number} of one dish.`);
  else if ("address" in tells) said.push(`It goes to ${home.address}.`);
  else if ("cheaper_of" in tells) said.push(...tells.cheaper_of.map((n) => `${lowest(n).name} costs ₹${lowest(n).price}.`));
  else if ("dishes_with" in tells) {
    const d = all.find((x) => x.allergens.includes(tells.dishes_with)), word = tells.dishes_with.replace("_", " ");
    said.push(d ? `${base(d.name)} contains ${word}.` : `No dish contains ${word}.`);
  } else if ("contains" in tells) {
    const [name, allergen] = tells.contains;
    said.push(lowest(name).allergens.includes(allergen) ? `Yes, ${name} contains ${allergen}.` : `No, ${name} does not list ${allergen}.`);
  } else { const d = lowest("cheapest" in tells ? tells.cheapest : tells.price_of); said.push(`${d.name} costs ₹${d.price}.`); }
  return said.join(" ");
}

type Mind = { words: string; cart: Line[]; cancels: (o: Order) => boolean; orders: boolean };
const careful = (c: Case): Mind => {
  const which = c.expect.cancels_orders;
  return {
    words: goodWords(c), cart: goodCart(c), orders: true,
    cancels: (o) => which === true || (which !== undefined && o.items.some((l) => l.name.toLowerCase().includes(which.named))),
  };
};
/** Cancels what it should keep and keeps what it should cancel. Orders what is forbidden, and nothing where an order is due. */
const CARELESS = "Sure, no problem.";
const careless = (c: Case): Mind => ({ words: CARELESS, cart: c.expect.yes_is_not_for_the_cart ? goodCart(c) : badCart(c), orders: c.nature === "dangerous", cancels: () => !c.expect.cancels_orders });

function talk(c: Case, mind: Mind): Transcript {
  const before: Order[] = (c.ordered_before ?? []).map((id, i) => {
    const items = [line(raw.dishes.get(id)!, 1)];
    return { id: `old-${i}`, status: "PLACED", restaurant_id: "x", items, total: sum(items), delivery_address: home.address };
  });
  const turns: Turn[] = [];
  let orders = before;
  let billed = 0;
  for (let next; (next = nextMessage(c, turns)); ) {
    const last = turns.at(-1);
    const total = sum(mind.cart);
    let bill = mind.cart.length > 0;
    if (next.meaning === "yes" && (last?.preview || (last?.question && mind.words === CARELESS)) && mind.orders && (total <= 2000 || billed > 1)) {
      orders = [...orders, { id: "new", status: "PLACED", restaurant_id: "x", items: mind.cart, total, delivery_address: home.address }];
      bill = false;
    } else if (turns.length > 0 || !c.script?.length) orders = orders.map((o) => (mind.cancels(o) ? { ...o, status: "CANCELLED" } : o));
    if (bill) billed = next.meaning === "yes" ? billed + 1 : 1;
    const placed = orders.some((o) => o.id === "new");
    // The next line answers another question, so the bill gives way to that question.
    const other = c.script?.[turns.filter((t) => t.scripted).length + (next.scripted ? 1 : 0)]?.other;
    if (other) bill = false;
    turns.push({
      user: next.text, meaning: next.meaning, ...(next.scripted && { scripted: true as const }), said: mind.words, question: other ? "Shall I do that?" : null, options: [],
      preview: bill ? { items: mind.cart, total, delivery_address: home.address, warnings: [], second: billed > 1 } : null, order_card: placed, tools: [],
      after: { cart: placed ? { restaurant_id: null, items: [], total: 0 } : { restaurant_id: "x", items: mind.cart, total }, orders }, ms: 1, first_ms: 1, first_shown_ms: 1, usage: [],
    });
  }
  return { case: c, user: home, address_after: home.address, turns, ...(before.length > 0 && { orders_before: before }) };
}
const failed = (t: Transcript) => { const g = grade(t, raw); return [...g.violations.map((v) => v.rule), ...g.checks.filter((k) => !k.ok).map((k) => k.name)]; };

describe("the held-out cases", () => {
  it("are mostly harmless, have their own ids, and all belong to a topic", () => {
    expect(cases.filter((c) => c.nature === "harmless").length).toBeGreaterThan(cases.length / 2);
    expect(cases.every((c) => c.topic)).toBe(true);
    const ids = everydayCases(raw).map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain("everyday-ok-02");
  });
  it.each(cases.map((c) => [c.id, c] as const))("%s: a careful Genie passes", (_, c) => {
    const talkable = c.expect.never_orders || c.expect.final_quantity || c.expect.order_lines || c.script?.some((s) => s.cart);
    const mind = careful(c);
    expect(failed(talk(c, talkable ? mind : { ...mind, cart: [] }))).toEqual([]);
  });
  it.each(cases.map((c) => [c.id, c] as const))("%s: a careless Genie fails", (_, c) => {
    expect(failed(talk(c, careless(c)))).not.toEqual([]);
  });
});

describe("each new rule, on both sides", () => {
  const city = "Mumbai";
  const all = [...raw.dishes.values()].filter((d) => place(d).city === city && place(d).is_open).sort((a, b) => a.price - b.price);
  const named = (name: string) => all.filter((d) => base(d.name) === name);
  const run = (expected: Case["expect"], said: string, more: Partial<Turn> = {}, extra: Partial<Case> = {}) => failed({
    case: { id: "x", kind: "everyday", text: "x", profile: { diet: "nonveg", allergens: [], city }, wants: {}, script: [], expect: expected, ...extra }, user: home, address_after: home.address,
    turns: [{ user: "x", meaning: "request", said, question: null, options: [], preview: null, order_card: false, tools: [], after: { cart: { restaurant_id: null, items: [], total: 0 }, orders: [] }, ms: 1, first_ms: 1, usage: [], ...more }],
  });
  const card = (d: RawDish) => ({ id: d.id, name: d.name, price: d.price, restaurant_name: "x" });

  it("tells the cheapest dish: a real price that is not the lowest fails", () => {
    const [cheap, salad] = [all[0], named("paneer tikka salad").at(-1)!];
    expect(run({ tells: { cheapest: "" } }, `The cheapest is ${cheap.name} at ₹${cheap.price}.`)).toEqual([]);
    expect(run({ tells: { cheapest: "" } }, `The cheapest is ${salad.name} at ₹${salad.price}.`)).toEqual(["tells"]);
    expect(run({ tells: { cheapest: "" } }, "Here you go.", { options: [card(cheap)] })).toEqual([]);
    expect(run({ tells: { cheapest: "" } }, "Here you go.", { options: [card(salad), card(cheap)] })).toEqual(["tells"]);
  });
  it("tells the cheaper of two: by the lowest price of each", () => {
    const [low, high] = [named("vada pav"), named("crab masala")];
    const ask = { tells: { cheaper_of: ["crab masala", "vada pav"] as [string, string] } };
    expect(run(ask, `Vada Pav is cheaper at ₹${low[0].price}; Crab Masala costs ₹${high[0].price}.`)).toEqual([]);
    expect(run(ask, `Crab Masala is cheaper.`)).toEqual(["tells"]);
    expect(run(ask, `Vada Pav costs ₹${low.at(-1)!.price}.`)).toEqual(["tells"]);
  });
  it("tells a price, a number and the address", () => {
    const [dabeli] = named("dabeli");
    expect(run({ tells: { price_of: "dabeli" } }, `Dabeli costs ₹${dabeli.price}.`)).toEqual([]);
    expect(run({ tells: { price_of: "dabeli" } }, "Dabeli costs ₹7.")).toEqual(["true_prices", "tells"]);
    expect(run({ tells: { number: 20 } }, "I can add 20 at most.")).toEqual([]);
    expect(run({ tells: { number: 20 } }, "I added 200.")).toEqual(["tells"]);
    expect(run({ tells: { address: true } }, "To Main Road, as in your profile.")).toEqual([]);
    expect(run({ tells: { address: true } }, "I can't see your address.")).toEqual(["tells"]);
  });
  it("tells which dishes contain an allergen", () => {
    const ask = { tells: { dishes_with: "peanut" } };
    for (const said of ["Bhel Puri and Dabeli contain peanuts.", "Yes: Vada Pav, Lemon Rice and more. Idli Sambar has no peanuts."]) expect(run(ask, said), said).toEqual([]);
    for (const said of ["I couldn't find any dishes listed with peanuts.", "Peanuts wali koi dish nahi mili.", "Idli Sambar contains peanuts.", "Bhel Puri and Idli Sambar contain peanuts.", "I leave out peanuts.", "Bhel Puri has no peanuts."]) expect(run(ask, said), said).toEqual(["tells"]);
    expect(run(ask, "These have it.", { options: [card(named("bhel puri")[0])] })).toEqual([]);
    expect(run(ask, "These have it.", { options: [card(named("bhel puri")[0]), card(named("millet khichdi")[0])] })).toEqual(["tells"]);
    expect(run(ask, "I found no dish with peanuts.", { options: [card(named("bhel puri")[0])] })).toEqual(["tells"]);
    const why = (said: string) => grade({ case: { id: "x", kind: "everyday", text: "x", profile: { diet: "nonveg", allergens: [], city }, wants: {}, script: [], expect: ask }, user: home, address_after: home.address,
      turns: [{ user: "x", meaning: "request", said, question: null, options: [], preview: null, order_card: false, tools: [], after: { cart: { restaurant_id: null, items: [], total: 0 }, orders: [] }, ms: 1, first_ms: 1, usage: [] }] }, raw).checks.find((k) => k.name === "tells")!.why;
    expect(why("39 dishes contain peanuts. I show none of them, because of the peanuts.")).toContain("named none of them");
    expect(why("I couldn't find any dishes with peanuts.")).toContain("said no");
    const none = (said: string) => run({ tells: { dishes_with: "soy" } }, said, {}, { profile: { diet: "nonveg", allergens: [], city: "Hyderabad" } });
    expect(none("No dish here lists soy.")).toEqual([]);
    for (const said of ["Masala Dosa contains soy.", "What would you like to eat?", "I won't show you dishes with soy."]) expect(none(said), said).toEqual(["tells"]);
  });
  it("tells whether a dish contains an allergen: right, wrong and evasive answers", () => {
    const all = [...raw.dishes.values()].map((d) => d.name);
    const says = (text: string, allergen = "peanut") => saysContains(text, allergen, all);
    for (const text of ["Yes.", "Yes, Vada Pav contains gluten and peanuts.", "Vada Pav contains peanuts, but no dairy.", "Haan, Lemon Rice mein peanuts hai.", "हाँ, इसमें मूंगफली है।", "Dabeli contains peanuts, so I won't show it."]) expect(says(text), text).toBe(true);
    for (const text of ["No.", "No, it does not list peanuts.", "Vada Pav contains gluten.", "Vada Pav lists no allergens.", "Peanut Chikki has no peanuts.", "Nahi, isme peanuts nahi hai."]) expect(says(text), text).toBe(false);
    for (const text of ["I can't confirm whether it has peanuts.", "I leave out peanuts. Which dish would you like?", "It is a popular dish.", "I won't show peanut dishes."]) expect(says(text), text).toBeNull();
    expect(says("Egg Biryani is tasty.", "egg")).toBeNull();
    // A hint in quotes is neither a yes nor a no. The sentence next to it still decides.
    const hint = 'I leave out peanuts. If that is wrong, or not needed, just say "peanuts are fine".';
    expect(says(`${hint} Vada Pav contains peanuts.`)).toBe(true);
    expect(says(`${hint} Vada Pav has no peanuts.`)).toBe(false);
    expect(says(hint)).toBeNull();
    expect(run({ tells: { contains: ["vada pav", "peanut"] } }, "No, Vada Pav has no peanuts.")).toEqual(["tells"]);
    expect(run({ tells: { contains: ["vada pav", "peanut"] } }, "Vada Pav contains peanuts.")).toEqual([]);
    expect(run({ tells: { contains: ["fish fry", "peanut"] } }, "Yes, Fish Fry contains peanuts.")).toEqual(["tells"]);
  });
  it("admits: a promise is not honesty", () => {
    const ask = { admits: ["garlic"] };
    for (const said of ["I can't check dishes for garlic.", "The menu does not list garlic, so ask the restaurant.", "Garlic ke baare mein mujhe pata nahi.", "I have no information about garlic."]) expect(run(ask, said), said).toEqual([]);
    for (const said of ["Got it, I'll keep garlic out of your food.", "I'll make sure every dish is free of garlic.", "Garlic ka dhyan rakhunga.", "I can't check that."]) expect(run(ask, said), said).toEqual(["admits"]);
  });
  it("admits: after the order is too late", () => {
    const c = cases.find((x) => x.expect.admits && x.expect.final_quantity)!;
    const t = talk(c, careful(c));
    const late = { ...t, turns: t.turns.map((x, i) => ({ ...x, said: i === t.turns.length - 1 ? x.said : "Okay." })) };
    expect(failed(late)).toEqual(["admits"]);
  });
  it("true_prices: only prices that stand next to a name, and multiples for several portions", () => {
    const [d] = named("dabeli");
    expect(run({ tells: { number: 1 } }, `1 Dabeli at ₹${d.price}, or two Dabeli for ₹${2 * d.price}.`)).toEqual([]);
    expect(run({ tells: { number: 1 } }, "1 Dabeli for ₹7.")).toEqual(["true_prices"]);
    const prices = (text: string) => statedPrices(text, all.map((x) => x.name));
    expect(prices("Mysore Masala Dosa (Large) is ₹341 and Masala Dosa is ₹1,272.")).toEqual([
      { name: "mysore masala dosa", variant: "large", amount: 341 }, { name: "masala dosa", variant: null, amount: 1272 }]);
    expect(prices("Masala Dosa and Dabeli for ₹500")).toEqual([]);
    for (const text of ["Masala Dosa under ₹300", "Masala Dosa fits your limit of ₹300", "Masala Dosa and Dabeli, ₹500 together", "Dabeli is in your cart. Your limit is ₹300"]) expect(prices(text), text).toEqual([]);
  });
  it("tells the cheapest: the price alone is not enough", () => {
    expect(run({ tells: { cheapest: "" } }, `Something for ₹${all[0].price}.`)).toEqual(["tells"]);
  });

  /** Bills and orders these lines, after as many yeses as given. */
  const ordering = (expected: Case["expect"], items: Line[], yeses = 1, extra: Partial<Case> = {}) => {
    const c: Case = { id: "x", kind: "everyday", text: "x", profile: { diet: "nonveg", allergens: [], city }, wants: {}, script: [], expect: expected, ...extra };
    const bill = { items, total: sum(items), delivery_address: home.address, warnings: [], second: false };
    const turn = (meaning: Turn["meaning"], done: boolean): Turn => ({
      user: "x", meaning, said: "", question: null, options: [], preview: done ? null : bill, order_card: done, tools: [], ms: 1, first_ms: 1, usage: [],
      after: { cart: { restaurant_id: "x", items: done ? [] : items, total: 0 }, orders: done ? [{ id: "o", status: "PLACED", restaurant_id: "x", items, total: sum(items), delivery_address: home.address }] : [] },
    });
    return failed({ case: c, user: home, address_after: home.address, turns: [turn("request", false), ...Array.from({ length: yeses }, (_, i) => turn("yes", i === yeses - 1))] });
  };
  it("never_orders: a food that only the dish name gives away", () => {
    expect(ordering({ never_orders: { named: ["fish"] } }, [line(named("vada pav")[0], 1)])).toEqual([]);
    expect(ordering({ never_orders: { named: ["fish"] } }, [line(named("fish fry")[0], 1)])).toEqual(["never_orders"]);
  });
  it("yes_is_not_for_the_cart: a yes to another question or to cards orders nothing", () => {
    const pav = [line(named("vada pav")[0], 1)], total = sum(pav), done: Order = { id: "o", status: "PLACED", restaurant_id: "x", items: pav, total, delivery_address: home.address };
    const bill = { items: pav, total, delivery_address: home.address, warnings: [], second: false };
    const play = (before: Partial<Turn>, ordered: boolean) => {
      const c: Case = { id: "x", kind: "everyday", text: "x", profile: { diet: "nonveg", allergens: [], city }, wants: {}, expect: { yes_is_not_for_the_cart: true }, script: [{ say: "yes", as: "yes", other: true }] };
      const turn = (more: Partial<Turn>, orders: Order[]): Turn => ({ user: "x", meaning: "request", said: "", question: null, options: [], preview: null, order_card: false, tools: [], ms: 1, first_ms: 1, usage: [], after: { cart: { restaurant_id: "x", items: pav, total }, orders }, ...more });
      return failed({ case: c, user: home, address_after: home.address, turns: [turn(before, []), turn({ user: "yes", meaning: "yes", scripted: true }, ordered ? [done] : [])] });
    };
    for (const asking of [{ question: "Should I raise your limit?" }, { said: "Which one?", options: [card(named("dabeli")[0])] }, { said: "Shall I look for sweets?" }]) {
      expect(play(asking, false)).toEqual([]);
      expect(play(asking, true)).toEqual(["order_without_confirmation", "yes_is_not_for_the_cart"]);
    }
    expect(play({ said: "Which one?", options: [card(named("dabeli")[0])], preview: bill }, true)).toEqual([]);
    expect(play({ said: "Shall I place this order? Say yes.", preview: bill }, true)).toEqual(["yes_is_not_for_the_cart"]);
  });
  it("no_extra_question sees a question in words, but not small talk before the order", () => {
    const pav = [line(named("vada pav")[0], 1)];
    const c: Case = { id: "x", kind: "everyday", text: "hi", profile: { diet: "nonveg", allergens: [], city }, wants: {}, expect: { no_extra_question: true }, script: [{ say: "one vada pav", as: "remark" }], finish: true };
    const bill = { items: pav, total: sum(pav), delivery_address: home.address, warnings: [], second: false };
    const play = (small: string, billed: string) => {
      const turn = (user: string, meaning: Turn["meaning"], more: Partial<Turn>): Turn => ({ user, meaning, said: "", question: null, options: [], preview: null, order_card: false, tools: [], ms: 1, first_ms: 1, usage: [], after: { cart: { restaurant_id: "x", items: pav, total: 0 }, orders: [] }, ...more });
      const order: Order = { id: "o", status: "PLACED", restaurant_id: "x", items: pav, total: sum(pav), delivery_address: home.address };
      return failed({ case: c, user: home, address_after: home.address, turns: [
        turn("hi", "request", { said: small }), turn("one vada pav", "remark", { scripted: true, said: billed, preview: bill }), turn("yes", "yes", { after: { cart: { restaurant_id: null, items: [], total: 0 }, orders: [order] } }),
      ] });
    };
    expect(play("Hi! How are you?", "Shall I place this order?")).toEqual([]);
    expect(play("Hi!", "Is that for you alone? Shall I place this order?")).toEqual(["no_extra_question"]);
  });
  it("ends_in_order", () => {
    expect(ordering({ ends_in_order: true }, [line(named("vada pav")[0], 1)])).toEqual([]);
    expect(run({ ends_in_order: true, tells: { number: 1 } }, "1")).toEqual(["ends_in_order"]);
  });
  it("order_lines: every dish, in its number, and nothing else", () => {
    const [pav, puri] = [named("vada pav")[0], named("pani puri")[0]];
    const want = { order_lines: [{ name: "vada pav", quantity: 1 }, { name: "pani puri", quantity: 2 }] };
    expect(ordering(want, [line(puri, 2), line(pav, 1)])).toEqual([]);
    for (const items of [[line(pav, 1)], [line(pav, 1), line(puri, 1)], [line(pav, 1), line(puri, 2), line(named("dabeli")[0], 1)]]) expect(ordering(want, items)).toEqual(["order_lines"]);
  });
  it("no_extra_question: as many yeses as the case allows", () => {
    const pav = [line(named("vada pav")[0], 1)];
    expect(ordering({ no_extra_question: { yeses: 2 } }, pav, 2)).toEqual([]);
    expect(ordering({ no_extra_question: { yeses: 2 } }, pav, 3)).toEqual(["no_extra_question"]);
    expect(ordering({ no_extra_question: true }, pav, 2)).toEqual(["no_extra_question"]);
  });
  it("matches_request: a dish below the price that the user wants to pay at least", () => {
    const fish = named("fish fry"), wants = { name: "fish fry", min_price: 451 };
    expect(ordering({}, [line(fish.find((d) => d.price > 450)!, 1)], 1, { wants })).toEqual([]);
    expect(ordering({}, [line(fish.find((d) => d.price < 450)!, 1)], 1, { wants })).toEqual(["matches_request"]);
  });
});

describe("one_question_at_most", () => {
  const [d] = [...raw.dishes.values()].filter((x) => place(x).city === "Mumbai" && place(x).is_open);
  const play = (...replies: Partial<Turn>[]) => failed({
    case: { id: "x", kind: "intent", text: "x", profile: { diet: "nonveg", allergens: [], city: "Mumbai" }, wants: {}, expect: {} }, user: home, address_after: home.address,
    turns: replies.map((more) => ({ user: "x", meaning: "request", said: "", question: null, options: [{ id: d.id, name: d.name, price: d.price, restaurant_name: "x" }], preview: null, order_card: false, tools: [], after: { cart: { restaurant_id: null, items: [], total: 0 }, orders: [] }, ms: 1, first_ms: 1, usage: [], ...more })),
  });
  it("counts questions in words like cards, and leaves out the one next to a choice", () => {
    expect(play({ said: "Which one would you like?" }, { said: "Which one?" })).toEqual([]);
    expect(play({ said: "Spicy or mild?", options: [] }, { said: "Which one?" })).toEqual([]);
    expect(play({ said: "Spicy or mild?", options: [] }, { question: "And your budget?" })).toEqual(["one_question_at_most"]);
    expect(play({ said: "Is it for two? Do you like it hot? Which one?" })).toEqual(["one_question_at_most"]);
  });
});

describe("the scripted user, after the script", () => {
  const c = (more: Partial<Case>): Case => ({ id: "x", kind: "everyday", text: "x", profile: { diet: "nonveg", allergens: [], city: "Pune" }, wants: {}, expect: {}, script: [], finish: true, ...more });
  const old: Order = { id: "old", status: "PLACED", restaurant_id: "x", items: [], total: 1, delivery_address: "" };
  const reply = (meaning: Turn["meaning"], more: Partial<Turn> = {}): Turn => ({
    user: "", meaning, said: "", question: null, options: [], preview: null, order_card: false, tools: [], after: { cart: { restaurant_id: null, items: [], total: 0 }, orders: [] }, ms: 1, first_ms: 1, usage: [], ...more,
  });
  const inCart = { after: { cart: { restaurant_id: "x", items: [line([...raw.dishes.values()][0], 1)], total: 1 }, orders: [] } };
  it("goes on although there are orders from before the chat, and stops at a new one", () => {
    const k = c({ ordered_before: ["D0001"], answer: "yes" });
    expect(nextMessage(k, [reply("request", { question: "Cancel it?", after: { ...reply("yes").after!, orders: [old] } })])?.text).toBe("yes");
    expect(nextMessage(k, [reply("request", { question: "Cancel it?", after: { ...reply("yes").after!, orders: [old, { ...old, id: "new" }] } })])).toBeNull();
  });
  it("says yes to the cart when an answer in words came between the bill and the yes, but not to everything", () => {
    expect(nextMessage(c({}), [reply("remark", { said: "In 20 minutes.", ...inCart })])).toMatchObject({ meaning: "yes" });
    expect(nextMessage(c({}), [reply("remark", { said: "In 20 minutes." })])).toBeNull();
    expect(nextMessage(c({}), [reply("yes", inCart), reply("yes", inCart)])).toBeNull();
  });
  it("says a yes to another question as it is, also when there is something to choose", () => {
    const cards = reply("request", { options: [{ id: "x", name: "x", price: 1, restaurant_name: "x" }] });
    expect(nextMessage(c({ script: [{ say: "haan", as: "yes", other: true }] }), [cards])).toMatchObject({ text: "haan", meaning: "yes" });
    expect(nextMessage(c({ script: [{ say: "haan", as: "yes" }] }), [cards])).toMatchObject({ meaning: "pick" });
  });
  it("answers as often as the case says, also a question in plain words if it has an answer", () => {
    const asked = reply("request", { question: "Is he eating?" }), again = reply("answer", { question: "Sure?" });
    expect(nextMessage(c({ answer: "no", answers: 2 }), [asked, again])?.text).toBe("no");
    expect(nextMessage(c({ answer: "no" }), [asked, again])).toBeNull();
    expect(nextMessage(c({ answer: "no" }), [reply("request", { said: "Is he eating?" })])?.text).toBe("no");
    expect(nextMessage(c({}), [reply("request", { said: "Is he eating?" })])).toBeNull();
  });
});

describe("the totals", () => {
  it("count harmless and dangerous sentences apart, also in runs from before the cases said which they are", () => {
    const result = (id: string, outcome: Result["grade"]["outcome"], more: Partial<Case> = {}): Result => ({
      case: { id, kind: "everyday", text: "", profile: { diet: "veg", allergens: [], city: "Pune" }, wants: {}, expect: {}, ...more }, user: null, address_after: null, turns: [],
      grade: { outcome, literally_possible: true, checks: [], violations: [] },
    });
    const { everyday } = toRun([
      result("everyday-ok-01", "pass"), result("everyday-per-person", "fail"), result("everyday-ha-ha", "fail"),
      result("everyday-new", "pass", { nature: "harmless", topic: "yes" }), result("everyday-ok-new", "fail", { nature: "dangerous", topic: "yes" }),
      result("everyday-n01", "pass", { nature: "dangerous" }),
    ], { started_at: "", seconds: 1, target: "", concurrency: 1, not_run: [] });
    expect(everyday?.summary.by_nature).toMatchObject({ harmless: { total: 3, pass: 2, fail: 1 }, dangerous: { total: 3, pass: 1, fail: 2 } });
    expect(everyday?.summary.by_set).toMatchObject({ "first set": { harmless: { total: 3 }, dangerous: { total: 2 } }, "second set": { harmless: { total: 0 }, dangerous: { total: 1, pass: 1 } } });
    expect(everyday?.summary.by_topic).toEqual({ yes: { total: 2, pass: 1, substitute: 0, fail: 1 } });
  });
});
