import type { CUISINES } from "../db/schema";
import { amountsIn, isNumberWord, plain } from "./numbers";
import type { Reading } from "./reading";
import { nameHas } from "./shop";
import type { Wishes } from "./wishes";

/* Mistakes that the model makes with names and numbers, and that the words of the message can show. */

type Cuisine = (typeof CUISINES)[number];
/** How people name a cuisine. Only used to tell a wish from a part of a restaurant's name. */
const CUISINE_NAMES: Record<Cuisine, string> = {
  Desserts: "dessert desserts sweet sweets meetha mitha meethe mithai pudding मीठा मिठाई स्वीट डेजर्ट", Biryani: "biryani biriyani biryanis बिरयानी",
  Chinese: "chinese chini indochinese चाइनीज", "South Indian": "south साउथ दक्षिण", "North Indian": "north punjabi mughlai नॉर्थ पंजाबी मुगलई",
  "Street Food": "street snack snacks chaat chat nashta स्ट्रीट चाट स्नैक्स नाश्ता", Healthy: "healthy health light halka halki diet हेल्दी हल्का", Seafood: "seafood fish machli सीफूड मछली",
};
const count = (text: string, names: string[]) => (plain(text).toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? []).filter((w) => names.includes(w)).length;
/** "Sweet Corner 85" asks for no sweets, and "something sweet from Sweet Corner 85" does. */
const isAsked = (names: string[], restaurant: string, said: string) => count(said, names) > count(restaurant, names);

/** "Spice House 7" is not "Spice House", and models drop the number. */
const withNumber = (name: string, said: string) => (/\d/.test(name) ? name : new RegExp(`${name.replace(/[^\p{L}\p{M}]+/gu, "\\W+")}\\s+\\d+`, "iu").exec(said)?.[0] ?? name);

/** No dish costs less than ₹50, so a smaller number without a word for money is a count: "twenty will do". */
const LEAST = 50;
const MONEY = /₹|\brs\b|rupee|rupay|रुप|budget|बजट|limit|लिमिट|ceiling|\bcap\b|spend|under|below|less|above|within|\bkam\b|\bse (neeche|upar)|andar|\btak\b|\bmax|at most|\beach\b|\bper\b|\bmein\b|कम|अंदर|तक|में/i;

const REJECTS = /nah(i|in) chahiye|नहीं चाहिए|(don['’]?t|do not|no longer) (want|need)/i;
const HARMS = /allerg|एलर्जी|intoleran|can['’]?t (eat|have)|\bsick\b|never|kabhi|कभी/i;

export function correct(r: Reading, said: string, text: string, before: Pick<Wishes, "total" | "each">): Reading {
  const restaurant = r.restaurant && withNumber(r.restaurant, said);
  let { cuisine, items, pick, intent } = r;
  if (restaurant && cuisine && !isAsked(CUISINE_NAMES[cuisine].split(" ").map(plain), restaurant, said)) cuisine = null;
  if (restaurant) items = items.map((i) => (i.dish && nameHas(restaurant, i.dish) && !isAsked(i.dish.toLowerCase().split(/\s+/), restaurant, said) ? { ...i, dish: null } : i));
  // "2 kar do" holds one number, so it is not both the second card and a count of two.
  if (pick !== null && pick > 1 && items[0]?.quantity === pick && !(items[0].dish && nameHas(text, items[0].dish))) { items = [{ ...items[0], dish: null }]; pick = null; }

  const isCount = (s: Reading["statements"][number]) => s.direction === "states" && (((s.kind === "total" || s.kind === "each") && Number(s.value) > 0 && Number(s.value) < LEAST && !MONEY.test(said) && !amountsIn(said).some((n) => n >= LEAST))
    || (s.kind === "food" && s.allergens.length === 0 && isNumberWord(s.value)));
  const counts = r.statements.filter(isCount);
  if (counts.length > 0 && !items.some((i) => i.quantity !== null)) {
    const value = Number(counts[0].value) || isNumberWord(counts[0].value) || 1;
    items = items.length > 0 ? items.map((i, at) => (at === 0 ? { ...i, quantity: value } : i)) : [{ change: intent === "order" ? "add" : "set", dish: null, quantity: value, replaces: null }];
    if (intent === "confirm" || intent === "other") intent = "edit_cart";
  }
  // Whose wish it is was read in passing, and who eats was read from the whole message. The user's own wishes stay as they are.
  // If the two contradict each other, nobody knows, and the wish counts.
  type S = Reading["statements"][number];
  const whose = (s: S): S => (s.whose === "unclear" && r.eats === "only_user" ? { ...s, whose: "not_eating" } : s.whose === "not_eating" && r.eats === "others_too" ? { ...s, whose: "unclear" } : s);
  // "What can I get for 100?" is a question, and 100 is the limit all the same. It never touches a limit that is there.
  const isLimit = (s: S) => s.direction === "asks" && (s.kind === "total" || (s.kind === "each" && r.question === "availability" && items.some((i) => i.dish))) && s.whose === "user" && Number(s.value) > 0 && before.total === null && before.each === null
    && r.intent === "ask" && (r.question === "price" || r.question === "availability");
  // "Increase the budget to 1000" gives a new limit, and does not end the old one.
  const newLimit = (s: S) => (s.direction === "takes_back" && s.kind === "total" && !s.value ? amountsIn(s.quote).filter((n) => n >= LEAST && n !== before.total && n !== before.each) : []);
  const limit = (s: S): S => (isLimit(s) ? { ...s, direction: "states" } : newLimit(s).length === 1 ? { ...s, direction: "states", value: String(newLimit(s)[0]) } : s);
  // "Dosa nahi chahiye, cancel karo" is about an order, and dosas are welcome next time. A word about an allergy keeps the wish.
  const isRejectedOrder = (s: S) => intent === "cancel_order" && s.kind === "food" && s.allergens.length === 0 && REJECTS.test(said) && !HARMS.test(said)
    && items.every((i) => i.change === "remove" && i.dish !== null && nameHas(i.dish, s.value));
  return { ...r, statements: r.statements.filter((s) => !isCount(s) && !isRejectedOrder(s)).map(whose).map(limit), restaurant, cuisine, items, pick, intent };
}
