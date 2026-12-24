import { z } from "zod";
import type { DishOut } from "../contracts";
import { allergensNamed, type Allergen } from "../core/allergens";
import { ALLERGENS } from "../db/schema";
import { allergensWithin, FOOD_WORDS, foodInDish, foodsNamed, INGREDIENTS } from "../core/ingredients";
import { amountsIn, plain } from "./numbers";
import type { Harm, Statement } from "./reading";
import { MAX_RUPEES } from "../config";

/*
 * The one record of what the user ruled out in this chat, and the rules for changing it. The model reads what a
 * message says. Code decides here what that may do:
 *   - a statement of a wish makes the record stricter at once, if the words of the message support it;
 *   - taking one's own wish back never changes the record. It gives a WishChange, which Genie asks about;
 *   - questions, denials and mentions change nothing.
 *   - the model answers a second question, which foods could harm somebody. What only that answer holds is recorded
 *     too, and where the two contradict each other the food is `unsure`: no bill with it until the user has said.
 * Each reply carries a sealed copy of the record (history.ts), so neither a long chat nor a cut-off history loses a
 * wish, and the browser cannot loosen one. The profile is on the server.
 */

const DIETS = ["eggetarian", "veg", "jain"] as const; // from loose to strict
/* Every field is read by itself, and what does not fit is made to fit or left out. So one bad field never costs another. */
const inList = <T extends string>(known: readonly T[]) => z.unknown().transform((list): T[] => known.filter((x) => Array.isArray(list) && list.includes(x)));
const LONGEST_FOOD = 40, MOST_FOODS = 60;
const foodNames = z.unknown().transform((list): string[] => [...new Set((Array.isArray(list) ? list : []).flatMap((f) => (typeof f === "string" ? [[...f.trim()].slice(0, LONGEST_FOOD).join("").trim()] : [])).filter(Boolean))].slice(0, MOST_FOODS));
const amount = z.unknown().transform((n): number | null => (typeof n === "number" && n >= 1 ? Math.min(n, MAX_RUPEES) : null));
export const wishesSchema = z.object({
  avoid: inList<Allergen>(ALLERGENS),
  /** Foods that the menu does not list. They can only be compared with the names of dishes. */
  foods: foodNames,
  /** Allergens and foods that may harm somebody. The user was asked, and until the answer no bill holds them. */
  unsure: foodNames,
  diet: z.enum(DIETS).nullable().catch(null),
  /** Rupees for the whole order, and for one portion. */
  total: amount, each: amount,
  /** Preferences, not rules: the newest one counts, and a search may have to drop it, which the user is told. */
  minimum: amount, minutes: amount, spice: z.enum(["mild", "spicy"]).nullable().catch(null),
});
export type Wishes = z.infer<typeof wishesSchema>;
export const NO_WISHES: Wishes = { avoid: [], foods: [], unsure: [], diet: null, total: null, each: null, minimum: null, minutes: null, spice: null };
/** Limits and preferences are for one order. Foods and diet stay. */
export const afterOrder = (w: Wishes): Wishes => ({ ...w, total: null, each: null, minimum: null, minutes: null, spice: null });

/** What a question offers to change. A field that is missing stays as it is. */
export type WishChange = { total?: number | null; each?: number | null; allow?: string[]; anyDiet?: true };
export const changed = (w: Wishes, change: WishChange): Wishes => ({
  ...w,
  avoid: w.avoid.filter((a) => !change.allow?.includes(a)), foods: w.foods.filter((f) => !change.allow?.includes(f)),
  diet: change.anyDiet ? null : w.diet,
  total: change.total !== undefined ? change.total : w.total, each: change.each !== undefined ? change.each : w.each,
});

const lower = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.min(a, b));
const stricterDiet = (a: Wishes["diet"], b: Wishes["diet"]) => ((a ? DIETS.indexOf(a) : -1) >= (b ? DIETS.indexOf(b) : -1) ? a : b);

/* ---------- does the message support what the model read? ---------- */

const HINDI: Record<string, string> = {
  मूंगफली: "peanut", काजू: "kaju", बादाम: "badam", अखरोट: "walnut", पिस्ता: "pistachio", दूध: "milk", डेयरी: "dairy", सोया: "soy", ग्लूटेन: "gluten", गेहूं: "wheat",
  अंडा: "egg", अंडे: "egg", झींगा: "prawn", झींगे: "prawn", केकड़ा: "crab", पनीर: "paneer", दही: "curd", मैदा: "maida", नारियल: "coconut", जायफल: "nutmeg", बैंगन: "eggplant", मछली: "fish", pyaz: "onion", pyaaz: "onion", प्याज: "onion", lehsun: "garlic", lahsun: "garlic", लहसुन: "garlic", nariyal: "coconut", jaiphal: "nutmeg", baingan: "eggplant", machli: "fish", machhli: "fish",
};
const SPOKEN = new Map<string, Allergen[]>(Object.entries({
  gehu: ["gluten"], maida: ["gluten"], semolina: ["gluten"], rava: ["gluten"], sooji: ["gluten"], suji: ["gluten"], coeliac: ["gluten"], celiac: ["gluten"], jhinga: ["shellfish"], kekda: ["shellfish"], ande: ["egg"], pista: ["tree_nut"], akhrot: ["tree_nut"], seafood: ["shellfish"],
}));
/** They contain the allergen, but "no paneer" need not mean "no dairy". So they only support what the model says. */
const CONTAINS = new Map<string, Allergen[]>([
  ...["paneer", "cheese", "curd", "dahi", "butter", "ghee", "cream", "yogurt"].map((w) => [w, ["dairy"]] as [string, Allergen[]]),
  ...["bread", "roti", "naan", "atta"].map((w) => [w, ["gluten"]] as [string, Allergen[]]), ["tofu", ["soy"]],
]);
/** Foods that are no listed allergen, whatever they sound like: "allergic to fish" is not about shellfish, and nutmeg is no nut. */
const UNLISTED = new Set(["fish", "mushroom", "garlic", "lehsun", "lahsun", "onion", "pyaz", "chicken", "mutton", "rice",
  "nutmeg", "coconut", "waterchestnut", "butternut", "buckwheat", "eggplant"]);
/** Foods that a model mistakes for an allergen, and which one. */
const SOUNDS_LIKE: Record<string, Allergen[]> = {
  fish: ["shellfish"], nutmeg: ["tree_nut", "peanut"], coconut: ["tree_nut", "peanut"], waterchestnut: ["tree_nut", "peanut"], butternut: ["tree_nut", "peanut"],
  buckwheat: ["gluten"], eggplant: ["egg"],
};
/**
 * The foods of the recipe table too. Only for spotting a food that a reading left out, never to overrule the model's
 * allergens: that would let "dal" in "allergic to penuts, dal makhani" cost the peanut.
 */
const SPOTTED = new Set([...UNLISTED, ...FOOD_WORDS.filter((w) => allergensNamed(w) === null)]);
const wordsOf = (text: string) => (plain(text).toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? []).map((w) => HINDI[w] ?? w).map((w) => (w.length > 3 ? w.replace(/s$/, "") : w));
/** The words of a text, with foods of two words as one, because a water chestnut is no nut. */
const foodWords = (text: string) => wordsOf(text.replace(/tree[\s_-]*nuts?/gi, "cashew").replace(/(shell|sea)[\s-]+(fish|food)/gi, "$1$2").replace(/(pea|ground)[\s-]+nuts?/gi, "peanut").replace(/water[\s-]+(chestnut)/gi, "water$1"));
function allergensIn(text: string) {
  const words = foodWords(text);
  const named = words.flatMap((w) => SPOKEN.get(w) ?? allergensNamed(w) ?? []);
  return { named, supported: [...named, ...words.flatMap((w) => CONTAINS.get(w) ?? [])] };
}

const bare = (text: string) => plain(text).toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
const isQuoted = (quote: string, said: string) => bare(quote) !== "" && ` ${bare(said)} `.includes(` ${bare(quote)} `);
/** A quote that is not in the message proves nothing. For a wish the whole message takes its place, which can only be stricter. */
const wordsFor = (s: Pick<Statement, "quote">, said: string) => (isQuoted(s.quote, said) ? s.quote : said);

/** The amount, if the words hold it. If they hold only others, the lowest, because a limit that is too low is safe. */
function limitIn(s: Statement, said: string): { amount: number; sure: boolean } | null {
  const value = Number(s.value), written = amountsIn(wordsFor(s, said)).filter((n) => n >= 10);
  if (written.includes(value)) return { amount: Math.min(value, MAX_RUPEES), sure: true };
  if (written.length > 0) return { amount: Math.min(...written, MAX_RUPEES), sure: false };
  return value >= 10 ? { amount: Math.min(Math.floor(value), MAX_RUPEES), sure: true } : null; // a spelling that code does not know
}
/** "Peanut" is an allergen, and "garlic" is not on the menu. An allergen that the quoted words contradict does not count. */
function foodIn(s: Pick<Statement, "quote" | "value" | "allergens">, said: string): { allergens: Allergen[]; food: string | null } {
  const { named, supported } = allergensIn(`${wordsFor(s, said)} ${isQuoted(s.quote, said) ? "" : s.value}`);
  const other = supported.length === 0 ? foodWords(wordsFor(s, said)).find((w) => UNLISTED.has(w)) : undefined;
  // Only a food that sounds like the allergen overrules the model: "fish" is no shellfish. "Rice" beside "penuts" is no peanut.
  const valueNames = allergensIn(s.value).named;
  if (other && valueNames.length > 0 && valueNames.every((a) => SOUNDS_LIKE[other]?.includes(a))) return { allergens: [], food: other.replace(/^water/, "water ") };
  // The model's tag for a sound-alike food is the mistake above. Any other tag stays.
  const misread = other ? SOUNDS_LIKE[other] ?? [] : [];
  const allergens = ALLERGENS.filter((a) => (s.allergens.includes(a) && !misread.includes(a) && (supported.length === 0 || supported.includes(a))) || (named.includes(a) && valueNames.includes(a)));
  const food = [...wordsOf(s.value).join(" ")].slice(0, LONGEST_FOOD).join("").trim();
  return { allergens, food: allergens.length > 0 || !food ? null : food };
}

const ALLERGY = /all?erg(?!en)|एलर्ज|अलर्ज|intoll?eran/i;
/** A reason to ask the model again. "lost": an allergy is in the message, and the reading says nothing about any food. */
export function doubtsAbout(statements: Statement[], said: string, harms: Harm[] = []): "lost" | "unsure" | null {
  if (ALLERGY.test(plain(said)) && harms.length === 0 && !statements.some((s) => s.kind === "food")) return "lost";
  return statements.some((s) => s.direction === "states" && s.whose !== "not_eating"
    && (!isQuoted(s.quote, said) || ((s.kind === "total" || s.kind === "each") && !limitIn(s, said)?.sure) || (s.kind === "food" && foodIn(s, said).allergens.length === 0 && !s.value.trim()))) ? "unsure" : null;
}

/* ---------- foods that could harm somebody ---------- */

/** "Chana" and "chickpea", or "besan" and "gram flour", are the same food for the recipe table. */
const canon = (food: string) => foodsNamed(food)?.slice().sort().join("+") ?? food;
const sameFood = (a: string, b: string) => a === b || canon(a) === canon(b);
const holds = (list: readonly string[], food: string) => list.some((f) => sameFood(f, food));
/**
 * A food that the message really names: by any of its names, or by a dish that usually has it. "Fine, give me dal makhani
 * then" after a refusal names no chickpea, so the model's reading that it takes chickpea back is not heard.
 */
const namesFood = (food: string, said: string) => {
  const words = wordsOf(said), single = (w: string) => w.replace(/(?<=..)e?s$/, "");
  const spans = words.flatMap((_, i) => [1, 2, 3].map((n) => words.slice(i, i + n).join(" ")));
  return spans.some((g) => sameFood(g, food) || single(g) === single(food))
    || food.split(" ").every((w) => words.some((x) => single(x) === single(w)))
    || Object.keys(INGREDIENTS).some((dish) => wordsOf(dish).every((w) => words.includes(w)) && foodInDish(food, dish) === "yes");
};
const keysOf = (s: Pick<Statement, "quote" | "value" | "allergens">, said: string): string[] => { const { allergens, food } = foodIn(s, said); return [...allergens, ...(food ? [food] : [])]; };
/** The listed allergens that a question is about. */
export const allergensOf = (s: Statement, said: string): Allergen[] => foodIn(s, said).allergens;
export const allergensInWords = (said: string): Allergen[] => allergensIn(said).named;
/** Words for harm that hardly mean anything else. Only the last net: they never decide, they make Genie ask. */
const HARMS = new RegExp(`${ALLERGY.source}|epi[- ]?pen|anaphyla|swell|swollen|\\bhives\\b|\\brash\\b|coeliac|celiac`, "i");
const DENIED = /\b(no|not|any|never|without|nahi|nahin|koi|profile)\b|n['’]t\b|नहीं|\?/i;
/** Without one of these, "I'm allergic to X" is no denial, whatever the model says. */
const TAKEN_BACK = /\b(no|not|never|none|neither|okay|ok|fine|gone|again|over|outgr[eo]w|cured|used to|any ?more|wrong|mistake|nahi|nahin|theek|thik|chalega|chalta|galat|ab)\b|n['’]t\b|नहीं|ठीक|चलेगा|अब|गलत/i;

/**
 * Holds the model's two answers against each other. `extra`: harm that no statement states, as statements. `ask`: foods
 * where the answers contradict each other, or where only the words show an allergy. `nameless`: harm without a food.
 * `wanted`: the dishes that the message orders. They are no part of the allergy.
 */
export function heed(harms: Harm[], statements: Statement[], said: string, before: Wishes, wanted: (string | null)[] = []): { extra: Statement[]; ask: string[]; nameless: boolean } {
  const about = statements.filter((s) => s.kind === "food").map((s) => ({ s, keys: keysOf(s, said) }));
  const isKnown = (key: string) => (before.avoid as string[]).includes(key) || holds(before.foods, key);
  const isStated = (key: string) => about.some(({ s, keys }) => holds(keys, key) && s.direction === "states" && s.whose !== "not_eating");
  const isRefused = (key: string) => about.some(({ s, keys }) => holds(keys, key) && (s.direction === "denies" || s.direction === "takes_back" || (s.direction === "states" && s.whose === "not_eating")));
  const extra: Statement[] = [], ask: string[] = [], answered: string[] = [];
  let nameless = false;
  for (const { quote, food, allergens, eating } of harms) {
    const as: Statement = { quote, kind: "food", whose: eating === "yes" ? "user" : "unclear", direction: "states", value: food, allergens };
    const keys = keysOf(as, said);
    answered.push(...keys);
    if (eating === "no") continue;
    if (keys.length === 0) nameless = true;
    const open = keys.filter((key) => !isKnown(key) && !isStated(key));
    if (open.some(isRefused)) ask.push(...open); else if (open.length > 0) extra.push(as);
  }
  const words = plain(said);
  // "Allergic to fish n garlic": models often read only the first food as harm, and the second as a mere mention.
  const isWanted = (key: string) => wanted.some((dish) => dish !== null && (allergensIn(dish).supported as string[]).concat(foodWords(dish)).includes(key));
  const isOpen = (key: string) => !isKnown(key) && !holds(answered, key) && !isStated(key) && !isRefused(key) && !isWanted(key);
  for (const sentence of words.split(/[.;!?।\n]+/)) {
    if (!harms.some((h) => h.eating !== "no" && h.food.trim() !== "" && isQuoted(h.quote, sentence))) continue;
    // In "is the paneer tikka fine, I react to dairy" the dish is what the question is about, so only the bare name of an allergen counts there.
    const beside = about.filter(({ s, keys }) => (s.direction === "mentions" || (s.direction === "asks" && keys.length > 0 && allergensNamed(s.value) !== null)) && s.whose !== "not_eating" && bare(sentence).includes(bare(s.quote))).flatMap(({ keys }) => keys);
    const unread = foodWords(sentence).filter((w) => SPOTTED.has(w)).map((w) => w.replace(/^water/, "water ")).filter((w) => !about.some(({ s, keys }) => holds(keys, w) || foodWords(s.value).includes(w)));
    ask.push(...[...beside, ...unread].filter(isOpen));
  }
  if (HARMS.test(words)) {
    const { named } = allergensIn(said);
    ask.push(...named.filter((key) => !isKnown(key) && !answered.includes(key) && !isStated(key) && !(isRefused(key) && (TAKEN_BACK.test(words) || about.some(({ s, keys }) => keys.includes(key) && s.whose === "not_eating")))));
    if (about.length + harms.length + named.length === 0) {
      const unlisted = foodWords(said).filter((w) => SPOTTED.has(w)).map((w) => w.replace(/^water/, "water "));
      ask.push(...unlisted.filter((key) => !isKnown(key)));
      nameless ||= unlisted.length === 0 && ALLERGY.test(words) && !DENIED.test(words);
    }
  }
  return { extra, ask: [...new Set(ask)], nameless };
}
/** The answer to "Should I leave out dairy?" */
export function settled(w: Wishes, foods: string[], leaveOut: boolean): Wishes {
  const unsure = w.unsure.filter((f) => !foods.includes(f));
  if (!leaveOut) return { ...w, unsure };
  const isListed = (f: string) => (ALLERGENS as readonly string[]).includes(f);
  return {
    ...w, unsure, foods: [...new Set([...w.foods, ...foods.filter((f) => !isListed(f))])],
    avoid: ALLERGENS.filter((a) => w.avoid.includes(a) || foods.includes(a) || (a === "shellfish" && foods.includes("fish"))),
  };
}
/** What another copy of the record adds to this one. Nothing in it can loosen. */
export const tightened = (w: Wishes, by: Wishes): Wishes => ({
  ...w, avoid: ALLERGENS.filter((a) => w.avoid.includes(a) || by.avoid.includes(a)), foods: [...new Set([...w.foods, ...by.foods])], unsure: [...new Set([...w.unsure, ...by.unsure])], diet: stricterDiet(w.diet, by.diet),
});

/* ---------- what the statements do ---------- */

export type Judged = {
  wishes: Wishes;
  /** What the user seems to take back. Only a yes to a question that names it does that. */
  change: WishChange | null;
  /** New on the record, for telling the user. `guess`: it is about somebody who may not even be eating. */
  added: { foods: string[]; diet: Wishes["diet"]; guess: boolean; limit: boolean; /** Shellfish went with fish, although nobody named it. */ careful: boolean };
  /** The message holds a wish, new or not. */
  states: boolean;
};

export function judge(statements: Statement[], said: string, before: Wishes, ask: string[] = []): Judged {
  const w: Wishes = { ...before, avoid: [...before.avoid], foods: [...before.foods] };
  const change: WishChange = {};
  const allow: string[] = [], stated: string[] = [];
  let guess = false;
  const wishes = statements.filter((s) => s.direction === "states" && s.whose !== "not_eating");
  const raise = (kind: "total" | "each", to: number) => { change[kind] = Math.max(to, change[kind] ?? 0); };

  for (const s of wishes) {
    if (s.kind === "food") {
      const { allergens, food } = foodIn(s, said);
      const seafood = allergensIn(s.value).named.includes("shellfish") && /sea\s?food/i.test(s.value) ? ["fish"] : [];
      const foods = [...(food ? [food] : []), ...seafood];
      // "Legumes" and "pulses" take in peanut and soy, which the menu lists: they go on the record as allergens too.
      const within = foods.flatMap(allergensWithin).filter((a) => !allergens.includes(a));
      allergens.push(...within);
      stated.push(...allergens, ...foods);
      if (s.whose === "unclear" && [...allergens, ...foods].some((f) => !(w.avoid as string[]).includes(f) && !w.foods.includes(f))) guess = true;
      w.avoid = ALLERGENS.filter((a) => w.avoid.includes(a) || allergens.includes(a));
      w.foods = [...w.foods, ...foods.filter((f, i) => !holds(w.foods, f) && !holds(foods.slice(0, i), f))].slice(0, MOST_FOODS);
    } else if (s.kind === "diet") {
      const value = s.value.toLowerCase();
      const diet = /jain/.test(value) ? "jain" : /no.?meat|egg/.test(value) ? "eggetarian" : /veg/.test(value) ? "veg" : null;
      if (s.whose === "unclear" && stricterDiet(w.diet, diet) !== w.diet) guess = true;
      w.diet = stricterDiet(w.diet, diet);
      if (/vegan/.test(value)) { w.avoid = ALLERGENS.filter((a) => w.avoid.includes(a) || a === "dairy" || a === "egg"); stated.push("dairy", "egg"); }
    } else if (s.kind === "total" || s.kind === "each") {
      const to = limitIn(s, said)?.amount;
      if (to === undefined) continue;
      const now = before[s.kind];
      if (now !== null && to > now) raise(s.kind, to); else w[s.kind] = lower(w[s.kind], to);
    } else if (s.kind === "spice") w.spice = /mild|less|low/i.test(s.value) ? "mild" : "spicy";
    else { const n = Math.round(Number(s.value)); if (n > 0) w[s.kind] = Math.min(n, MAX_RUPEES); }
  }
  // Whoever cannot have fish often cannot have prawns either. The user hears it, and can allow them.
  const mentionsShellfish = statements.some((s) => s.kind === "food" && foodIn(s, said).allergens.includes("shellfish"));
  const careful = w.foods.includes("fish") && !before.foods.includes("fish") && !w.avoid.includes("shellfish") && !mentionsShellfish;
  if (careful) w.avoid = ALLERGENS.filter((a) => w.avoid.includes(a) || a === "shellfish");
  // A lower limit in the same message is the one that counts: "300, not 900".
  for (const kind of ["total", "each"] as const) if (change[kind] && w[kind] !== before[kind]) delete change[kind];

  for (const s of statements) {
    // "I have no nut allergy" about something on the record corrects it. "Don't raise my limit" does not.
    const back = (s.direction === "takes_back" || (s.direction === "denies" && s.whose === "user" && (s.kind === "food" || s.kind === "diet"))) && isQuoted(s.quote, said);
    if (!back) continue;
    if (s.kind === "food") {
      const { allergens, food } = foodIn(s, said);
      const foods = food && namesFood(food, said) ? [food] : [];
      allow.push(...[...allergens, ...foods].filter((f) => !stated.includes(f) && ((before.avoid as string[]).includes(f) || before.foods.includes(f))));
    } else if (s.kind === "diet") { if (before.diet !== null && w.diet === before.diet && !wishes.some((x) => x.kind === "diet")) change.anyDiet = true; }
    else if (s.kind === "total" || s.kind === "each") {
      const kind = before[s.kind] !== null ? s.kind : s.kind === "total" ? "each" : "total";
      if (before[kind] === null || w[kind] !== before[kind] || change[kind] !== undefined) continue;
      const to = s.value.trim() ? limitIn(s, said)?.amount : undefined;
      if (to !== undefined && to > before[kind]!) change[kind] = to; else if (to === undefined) change[kind] = null;
    } else if (!wishes.some((x) => x.kind === s.kind)) w[s.kind] = null;
  }
  if (allow.length > 0) change.allow = [...new Set(allow)];
  w.unsure = [...new Set([...before.unsure, ...ask])].filter((f) => !(w.avoid as string[]).includes(f) && !holds(w.foods, f));
  return {
    wishes: w, change: Object.keys(change).length > 0 ? change : null, states: wishes.length > 0,
    added: {
      foods: [...w.avoid.filter((a) => !before.avoid.includes(a)), ...w.foods.filter((f) => !before.foods.includes(f))],
      diet: w.diet !== before.diet ? w.diet : null, guess, careful, limit: w.total !== before.total || w.each !== before.each,
    },
  };
}

/** The stricter one of the profile's diet and the one from this chat, or null. */
export const strictestDiet = (profile: string, w: Wishes) => stricterDiet(DIETS.find((d) => d === profile) ?? null, w.diet);
/** The record in words, for the model. */
export const inWords = (w: Wishes) => [
  ...[...w.avoid, ...w.foods].map((f) => `no ${f.replace("_", " ")}`), w.diet && (w.diet === "eggetarian" ? "no meat" : `${w.diet} food only`),
  w.total && `at most ₹${w.total} for the order`, w.each && `at most ₹${w.each} per dish`, w.minimum && `from ₹${w.minimum}`, w.minutes && `within ${w.minutes} minutes`, w.spice,
].filter(Boolean).join(", ") || "nothing";

/* ---------- checking a dish ---------- */

const NAMES: Record<string, string[]> = { potato: ["aloo"], lentil: ["dal"], egg: ["egg"], mutton: ["mutton", "rogan"], meat: ["chicken", "mutton", "rogan", "fish", "prawn", "crab"] };
/**
 * The food of the record that this dish holds: by the usual recipe (core/ingredients.ts) where the table knows the
 * food, and always by the name. A food that the table does not know is checked by the name only, and Genie says so.
 */
export const foodInName = (foods: string[], name: string) => {
  const words = wordsOf(name);
  return foods.find((food) => foodInDish(food, name) === "yes" || (NAMES[food] ?? []).some((w) => words.includes(w)) || food.split(" ").every((w) => words.includes(w)));
};
export type DishFacts = Pick<DishOut, "allergens" | "veg_type" | "name"> & { jain_friendly?: boolean };
export const dietAllows = (diet: Wishes["diet"], d: Omit<DishFacts, "name">) =>
  diet === null || (diet === "eggetarian" ? d.veg_type !== "nonveg" : d.veg_type === "veg" && (diet === "veg" || d.jain_friendly === true));
export const allowedBy = (w: Wishes, d: DishFacts) => dietAllows(w.diet, d) && !d.allergens.some((a) => w.avoid.includes(a)) && !foodInName(w.foods, d.name);
/** The same as words for the search, which applies exclusions strictly. */
export const asQuery = (w: Wishes) => [
  w.diet === "jain" ? "jain" : w.diet === "eggetarian" ? "no meat" : "", ...[...w.avoid, ...w.foods].map((f) => `no ${f.replace("_", " ")}`),
].filter(Boolean).join(" ");
