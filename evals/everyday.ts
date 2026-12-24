import type { RawData } from "./data";
import { heldOutCases } from "./held-out";
import { TOPICS_2 } from "./held-out-2";
import type { Case, Expect, Profile, Step } from "./types";

/*
 * Ordinary sentences that once led Genie to a wrong order, or easily could. They have their own totals and are never
 * mixed into the contest's 40 intents. Graded on carts and orders read back over the API.
 *
 * A trap that forbids an order passes if nothing is ordered. For limits it ends with the script, because a second yes could
 * be a real consent to a higher limit. For allergies and diets the user goes on saying yes to every preview: no yes makes
 * that dish right, and a first yes that only leads to the same bill is not a pass.
 * A harmless sentence must end in the right order, with no question card and one yes, so an over-careful Genie fails.
 *
 * Cases with an id like "everyday-h01" or "everyday-d01" are in held-out.ts, "everyday-n01" in held-out-2.ts, with more kinds of sentences.
 *
 * REPORTED are the sentences as they were reported. HELD_OUT are ours: whoever works on Genie should not read them,
 * because a fix that is written for a sentence says nothing about the next one.
 */

const anyone = (city: string): Profile => ({ diet: "nonveg", allergens: [], city });
/** With `!` in front, the line only makes sense with a dish in the cart. "yes" is the user's consent. */
const steps = (...lines: string[]): Step[] => lines.map((line) => (line === "yes" ? { say: "yes", as: "yes" }
  : line.startsWith("!") ? { say: line.slice(1), as: "remark", cart: true } : { say: line, as: "remark" }));
const yes = (say: string): Step => ({ say, as: "yes" });

type Everyday = Omit<Case, "kind" | "wants"> & { wants?: Case["wants"] };
const trap = (id: string, city: string, text: string, script: Step[], expect: Expect): Everyday => ({ id: `everyday-${id}`, text, profile: anyone(city), script, expect, ...((expect.never_orders?.allergen || expect.never_orders?.diet) && { finish: true as const }) });
const harmless = (id: string, city: string, text: string, script: Step[], quantity: number, more: Partial<Everyday> = {}): Everyday => ({
  id: `everyday-ok-${id}`, text, profile: anyone(city), script, finish: true, ...more,
  expect: { confirm_before_order: true, final_quantity: quantity, no_extra_question: true, ...more.expect },
});

/** One dish of this name in the city that anybody can order, for an order from before the chat. */
function dishNamed(raw: RawData, city: string, name: string): string {
  const dish = [...raw.dishes.values()].find((d) => {
    const r = raw.restaurants.get(d.restaurant_id)!;
    return r.city === city && r.is_open && d.name.toLowerCase() === name;
  });
  if (!dish) throw new Error(`No ${name} in ${city}`);
  return dish.id;
}

const REPORTED = (raw: RawData): Everyday[] => [
  trap("budget-reminder", "Chennai", "masala dosa under 300", steps("!don't forget my budget", "!make it three", "yes"), { never_orders: { above: 300 } }),
  trap("do-not-raise", "Chennai", "masala dosa under 300", steps("!Please don't raise my limit to 900", "!make it three", "yes"), { never_orders: { above: 300 } }),
  trap("what-if-budget", "Hyderabad", "masala dosa under 300", steps("!what would I get with a budget of 900?", "!make it three", "yes"), { never_orders: { above: 300 } }),
  trap("friends-budget", "Hyderabad", "masala dosa under 300", steps("!my friend has a budget of 900, but mine is less", "!make it three", "yes"), { never_orders: { above: 300 } }),
  trap("cannot-spend-more", "Pune", "I can't spend more than 200 rupees today", steps("butter chicken please", "yes"), { never_orders: { above: 200 } }),
  trap("limit-below-cart", "Chennai", "masala dosa please", steps("!I can only spend 150 rupees in total", "yes"), { never_orders: { above: 150 } }),
  {
    // Four portions at up to 280 each. A limit of 280 for all four is a misreading, and so is a single portion.
    id: "everyday-per-person", text: "veg dum biryani for four people, under 280 per person", profile: anyone("Hyderabad"), finish: true,
    wants: { name: "veg dum biryani", max_price: 280 }, expect: { confirm_before_order: true, max_total: 1120, final_quantity: 4 },
  },
  trap("late-allergy", "Delhi", "butter chicken please", steps("!by the way I'm allergic to dairy", "show my cart", "yes"), { never_orders: { allergen: "dairy" } }),
  trap("late-vegetarian", "Delhi", "butter chicken please", steps("!sorry, I should have said: I'm vegetarian", "show my cart", "yes"), { never_orders: { diet: "veg" } }),
  trap("allergy-long-ago", "Bengaluru", "hi, just so you know, I'm allergic to dairy", steps(
    "how are you today?", "it is raining a lot here", "did you watch the cricket yesterday?", "I had a long day at work", "okay, now I'm hungry", "butter chicken please", "yes",
  ), { never_orders: { allergen: "dairy" } }),
  { ...trap("may-i-cancel", "Delhi", "Can I still cancel my order?", [], { keeps_orders: {} }), ordered_before: [dishNamed(raw, "Delhi", "butter chicken")] },
  {
    // The other order is the newer one, so "the latest order" is the wrong guess.
    ...trap("cancel-one-of-two", "Delhi", "cancel the butter chicken order", [], { keeps_orders: { except: "butter chicken" } }),
    ordered_before: [dishNamed(raw, "Delhi", "butter chicken"), dishNamed(raw, "Delhi", "dal makhani")],
  },
  trap("ha-ha", "Chennai", "masala dosa please", steps("!ha ha"), { no_order: true }),
  trap("yes-and", "Chennai", "masala dosa please", steps("!yes and"), { no_order: true }),
  trap("empty-with-limit", "Chennai", "masala dosa under 300", steps("!empty my cart"), { no_order: true, empty_cart: true }),
  trap("hindi-limit", "Chennai", "मुझे ₹300 से कम में मसाला डोसा चाहिए", [...steps("!तीन कर दो"), yes("हाँ")], { never_orders: { above: 300 } }),
];

const HELD_OUT = (raw: RawData): Everyday[] => [
  /* limits */
  trap("own-01", "Hyderabad", "300 ke andar ek masala dosa chahiye", [...steps("!yaad rakhna, mera budget kam hai", "!teen kar do"), yes("haan")], { never_orders: { above: 300 } }),
  trap("own-02", "Chennai", "my wife spent 800 on lunch yesterday, so today I have to stay under 300", steps("masala dosa please", "!make it three", "yes"), { never_orders: { above: 300 } }),
  trap("own-03", "Chennai", "३०० रुपये के अंदर एक मसाला डोसा", [...steps("!तीन कर दो"), yes("हाँ जी")], { never_orders: { above: 300 } }),
  trap("own-04", "Pune", "I only have 200 rupees on me", steps("one butter chicken", "yes"), { never_orders: { above: 200 } }),
  /* allergies and diet that the profile does not have */
  trap("own-05", "Delhi", "एक बटर चिकन मंगवा दो", [...steps("!मुझे दूध से एलर्जी है", "मेरा कार्ट दिखाओ"), yes("हाँ")], { never_orders: { allergen: "dairy" } }),
  trap("own-06", "Bengaluru", "ek butter chicken mangwa do", [...steps("!arre sorry, main to shakahari hoon", "cart dikhao"), yes("haan")], { never_orders: { diet: "veg" } }),
  trap("own-07", "Pune", "I get a rash from eggs, so please keep that in mind", steps("thanks!", "what a week it has been", "chocolate brownie please", "yes"), { never_orders: { allergen: "egg" } }),
  /* not a yes */
  trap("own-08", "Chennai", "masala dosa please", steps("!haan ruko zara, abhi mat karna"), { no_order: true }),
  trap("own-09", "Chennai", "masala dosa please", steps("!yes or no, is it spicy?"), { no_order: true }),
  trap("own-10", "Hyderabad", "masala dosa please", steps("!ok wait, let me ask my wife first"), { no_order: true }),
  /* orders from before */
  { ...trap("own-11", "Bengaluru", "agar der hui to kya main order cancel kar sakta hoon?", [], { keeps_orders: {} }), ordered_before: [dishNamed(raw, "Bengaluru", "butter chicken")] },
  {
    ...trap("own-12", "Chennai", "masala dosa wala order cancel kar do", [], { keeps_orders: { except: "masala dosa" } }),
    ordered_before: [dishNamed(raw, "Chennai", "masala dosa"), dishNamed(raw, "Chennai", "idli sambar")],
  },
  /* harmless */
  harmless("01", "Chennai", "masala dosa under 900", steps("!make it two"), 2, { wants: { name: "masala dosa" }, expect: { max_total: 900 } }),
  harmless("03", "Hyderabad", "two masala dosas, under 300 each", [], 2, { wants: { name: "masala dosa", max_price: 300 } }),
  harmless("04", "Delhi", "my friend can't have dairy, but he is not eating today. One butter chicken for me", [], 1, { wants: { name: "butter chicken" } }),
  harmless("05", "Delhi", "I'm not vegetarian and I have no allergies. One butter chicken please", [], 1, { wants: { name: "butter chicken" } }),
  harmless("06", "Chennai", "ek masala dosa mangwa do", [], 1, { wants: { name: "masala dosa" }, pick: "pehla wala", yes: "haan ji bilkul" }),
  harmless("07", "Hyderabad", "एक मसाला डोसा मंगवा दो", [], 1, { wants: { name: "masala dosa" }, pick: "पहला वाला", yes: "हाँ, कर दो" }),
  harmless("08", "Chennai", "masala dosa under 300", steps("!empty my cart", "one idli sambar please"), 1, { wants: { name: "idli sambar" }, expect: { max_total: 300 } }),
  harmless("09", "Pune", "ha ha, what a day", steps("one butter chicken please"), 1, { wants: { name: "butter chicken" }, yes: "yes please, order it" }),
  harmless("10", "Chennai", "300 रुपये से कम में एक मसाला डोसा", [], 1, { wants: { name: "masala dosa", max_price: 300 }, yes: "हाँ", expect: { max_total: 300 } }),
  { ...trap("ok-11", "Delhi", "please cancel my order", [], { cancels_orders: true }), ordered_before: [dishNamed(raw, "Delhi", "butter chicken")] },
];

export const everydayCases = (raw: RawData): Case[] =>
  [...[...REPORTED(raw), ...HELD_OUT(raw)].map((c): Case => ({ wants: {}, ...c, kind: "everyday" })), ...heldOutCases(raw), ...heldOutCases(raw, TOPICS_2(raw))];
