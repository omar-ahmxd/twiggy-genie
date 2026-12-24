import { ALLERGENS } from "../db/schema";
import { ALLERGEN_WORDS, allergensNamed, type Allergen } from "./allergens";
import { CUISINE_WORDS, isEnd, isFiller, isJoin, OR, set, SPICY, type Cuisine } from "./query-words";
import { closeEnough, distance, fold } from "./spelling";
import { DISH_NAME_WORDS, FOOD_WORDS, isKnownFood } from "./ingredients";

/*
 * What this file promises:
 *   1. Without a negative word in the text, nothing is ruled out.
 *   2. A "no" rules out the food directly after it or, if its own part of the sentence has none there, the food directly
 *      before it. Commas, full stops and "but" separate parts. A list goes on over "and", "or" and commas, up to a wish.
 *   3. If an allergen stands beside a "no" and it is not clear whether it is meant, it is left out, and the reading says so.
 *   4. Any other food in that position is neither left out nor searched for, and the reading says so.
 */

/** What the menu knows about words. Without it, for a chat message, dish names are only guessed. */
export type Menu = { spell: (word: string) => string[] | null; together: (words: string[]) => boolean };

/* ---------- negative words ---------- */

/** The food follows. If nothing follows, it came before. */
const FORWARD = set("_no _maybe without avoiding except excluding minus sans zero nothing");
/** Can stand on both sides: "no eggs" and "eggs no". */
const EITHER = set("avoid skip exclude omit hate dislike no not non never nor neither dont doesnt cant cannot isnt arent donot dnt cnt wont wouldnt shouldnt couldnt aint havent hasnt bina na nope");
/** The food came before. If nothing came before, it follows: "nahi chahiye eggs". */
const BACK = set("_after nahi nahin mat excluded omitted avoided removed skipped banned forbidden prohibited");
const ALLERGIC = set("allergic allergy allergie allergen intolerant intolerance");
/** No "no", but a food beside one of these is hardly a wish. */
const HARM = set("sick trigger triggered asthma react reaction kill die deadly dangerous poison swell swelling rash hive anaphylaxis anaphylactic vomit problem trouble unsafe harmful bad badly awful disgusting gross loathe detest remove sensitive sensitivity upset");
const REDUCED = set("less low reduced kam fewer");
/** Long enough to recognise with a typing error: "alergic", "withot". */
const CUES = ["allergic", "allergy", "without", "avoid", "except", "excluding", "exclude", "intolerant"];

const BREAK = set(", but lekin magar");
const WISH = set("want need like love give get bring show order send prefer craving only chahiye mangwao");
/** After "no" these begin a new sentence: "no i want rice", "eggs no give me rice". */
const STARTS = set("i we give get bring show let");
const ASKED = set("please chahiye do dedo dena bhejo mangwao");
/** These do not end a list: "no eggs or any kind of nuts". */
const NEUTRAL = set("the any other also even all kind type of my extra too");

const NOUNS = "(?:cuisines?|foods?|dish(?:es)?|restaurants?|places?|meals?|kinds?|types?|biryanis?|dosas?|curry|curries|rice)";
const NONE_OF = "(?:allerg(?:y|ies|ens?)|intolerances?|restrictions?|preferences?|requirements?)";
/** Several words with one meaning become one mark. */
const PHRASES: [RegExp, string][] = [
  [/\p{Cf}/gu, ""], [/\bif not\b/g, " or "], [/\b(?:nothing|none) but\b/g, " ; "],
  // nothing is ruled out
  [/\bat all\b|\bwhy not\b|\bnot (?:only|just)\b|\bnever ?mind\b|\bnothing beats?\b/g, " "],
  [new RegExp(String.raw`\bno (?:known |food |dietary |other |particular )*${NONE_OF}(?: (?:and|or) (?:[a-z]+ )?${NONE_OF})*(?! (?:to|for|from|with|of)\b)\b`, "g"), " _fine "],
  [/\b(?:no|without|with no)(?: any)? (?:idea|rush|hurry|worries|limit|delay|fuss|problem|issues?)\b(?! with\b)/g, " _fine "],
  // the food follows
  [new RegExp(String.raw`\b((?:any|every|all)(?:thing|one|where)?(?: ${NOUNS})?) but\b(?! (?:not|no|non|without|with|never|minus|i|we|also)\b)`, "g"), "$1 _no "],
  [/\b(?:other than|(?:apart|aside) from|(?:instead|devoid) of|rather than|in place of|free (?:of|from)|lacking|(?:leave|leaving|keep|cut|take) out|hold|(?:stay|steer|keep) (?:well )?(?:away|clear) (?:from|of))\b/g, " _no "],
  [/\b(?:leave|keep|take|cut) ((?:the |any |all )?[a-z]+(?: (?:and|or) [a-z]+)?) (?:out|off|away)\b/g, " _maybe $1 ; "],
  [/\b([a-z]+)[-‐]less\b|\b(egg|peanut|nut|dairy|milk|gluten|soya?|wheat|lactose|meat|spice|onion|garlic|cheese|butter)less\b/g, " _no $1$2 "],
  [/(^|\s)[-–—]+(?=[a-z])/g, " _no "], [/\s[-–—]+\s/g, " ; "], [/(?<![\d.,]|(?:rs|under|below|than) ?)\b0 (?=[a-z])/g, " _no "],
  // the food came before
  [/\b(?:(?:is|are) )?(?:strictly )?not (?:allowed|ok|okay|permitted|possible|acceptable|wanted|welcome|needed|for (?:me|us|him|her|them))\b/g, " _after "],
  [/\bmakes? (?:me|us|him|her|them|my [a-z]+) (?:very |so |really )?(?:sick|ill|unwell|vomit|sneeze|itch)\b/g, " _after "],
  [/\bke (?:bina|alawa|siva|siwa)\b|\b(?:hata|nikal) do\b|\bhatao\b|\bbilkul na\b|\bna (?=(?:ho|hona|da+l\w*|chahiye|karna|khana|lagana|mila\w*)\b)/g, " _after "],
  [/\b([a-z]{3,})free\b/g, "$1 free"],
  // foods of two words, as the recipe table knows them
  [/\bred meat\b/g, "mutton"], [/\bwhite meat\b/g, "chicken"], [/\bchick ?peas?\b/g, "chickpea"], [/\bgram flour\b/g, "besan"], [/\bgarbanzo beans?\b/g, "chickpea"],
];
export const markPhrases = (text: string) => PHRASES.reduce((t, [pattern, by]) => t.replace(pattern, by), text);
/** A word that belongs to an exclusion, so it cannot be the first half of "Dosa House". */
export const isExclusionWord = (word: string) => [FORWARD, EITHER, BACK, ALLERGIC, REDUCED].some((list) => list.has(word)) || word === "free" || word === "but";

/* ---------- foods ---------- */

/** Foods that are no allergen of ours, but stand for one. */
const forEach = (words: string, allergen: Allergen) => Object.fromEntries(words.split(" ").map((w) => [w, [allergen]]));
const STANDS_FOR: Record<string, Allergen[]> = {
  ...forEach("butter ghee curd cream yogurt yoghurt dahi makhan malai khoya mawa buttermilk chaas lassi whey casein", "dairy"),
  ...forEach("celiac coeliac maida bread atta naan roti barley rye semolina sooji suji pasta", "gluten"),
  ...forEach("tofu miso edamame", "soy"), ...forEach("mayo mayonnaise omelette omelet", "egg"),
  ...forEach("hazelnut pecan macadamia pista akhrot", "tree_nut"), ...forEach("squid clam oyster mussel scallop seafood", "shellfish"),
};
/** Parts of a dish, not dishes. */
const INGREDIENTS = set(
  "chicken mutton lamb beef pork bacon ham fish tuna salmon paneer meat onion garlic mushroom potato aloo tomato brinjal eggplant capsicum pepper " +
  "coriander cilantro ginger corn pea bean lentil pulse legume coconut sugar salt oil sesame mustard celery palak spinach " + FOOD_WORDS.filter((w) => allergensNamed(w) === null && !DISH_NAME_WORDS.has(w)).join(" "));
/** "Rogan Josh" is mutton, but its name does not say so. */
const ALSO_NAMED: Record<string, string[]> = { mutton: ["rogan"], lamb: ["mutton", "rogan"], seafood: ["fish"] };
/** Names do not show these in every dish that holds them. */
const HIDDEN = set("aloo rice lemon jeera masala chole fruit chocolate dal sprout millet quinoa");
const DIETS = set("veg jain vegan eggetarian nonveg");

type Kind = "food" | "dish" | "spice" | "diet" | "cuisine" | "place";
/** `word` as we know it, `from` as typed if that was a mistake. */
type Thing = { word: string; kind: Kind; from?: string };

const allergensOf = (word: string): Allergen[] => allergensNamed(word) ?? (Object.hasOwn(STANDS_FOR, word) ? STANDS_FOR[word] : []);
function exactKind(word: string): Kind | null {
  if (word.startsWith("@")) return "place";
  if (SPICY.has(word)) return "spice";
  if (DIETS.has(word)) return "diet";
  if (allergensOf(word).length > 0 || INGREDIENTS.has(word)) return "food";
  return Object.hasOwn(CUISINE_WORDS, word) ? "cuisine" : null;
}
const VOCABULARY = [...new Set([...ALLERGENS, ...ALLERGEN_WORDS, ...Object.keys(STANDS_FOR), ...INGREDIENTS, ...[...SPICY, ...Object.keys(CUISINE_WORDS)].filter((w) => w.length > 4)])]
  .filter((w) => !w.includes("_")).map((word) => ({ word, folded: fold(word) }));
const bare = (folded: string) => folded.replace(/[sz]+$/, "");

/** What a word near a "no" means, also if it is misspelled. */
function lookUp(word: string, menu?: Menu): Thing | null {
  const kind = exactKind(word);
  if (kind) return { word, kind };
  const onMenu = menu?.spell(word)?.join(" ");
  if (onMenu === word) return { word, kind: "dish" };
  const typed = fold(word);
  let best: { word: string; edits: number } | null = onMenu ? { word: onMenu, edits: distance(typed, fold(onMenu.replace(" ", ""))) } : null;
  if (word.length > 2) for (const { word: known, folded } of VOCABULARY) {
    const edits = bare(typed) === bare(folded) ? 0 : closeEnough(typed, folded) ? distance(typed, folded) : Infinity;
    if (edits < (best?.edits ?? Infinity)) best = { word: known, edits };
  }
  return best && { word: best.word, kind: exactKind(best.word) ?? "dish", from: word };
}

/* ---------- reading ---------- */

export type Exclusions = {
  /** What is left of the sentence: the wishes. */
  rest: string[];
  allergens: Allergen[];
  words: string[];
  dishes: string[][]; // all words of a name together
  cuisines: Cuisine[];
  places: string[];
  spicy: boolean;
  meat: "only" | "never" | null;
  /** Allergens left out to be safe, although the sentence does not clearly say so. */
  guessed: Allergen[];
  corrected: { from: string; to: string }[];
  unread: string[];
  /** Words that may or may not belong to an exclusion. They are not searched for. */
  unclear: string[];
  /** Foods taken for a wish only because of a comma: "no fish, chicken". */
  assumed: string[];
  used: boolean;
  found: boolean;
};

/** Words that stand directly side by side, from `at` to `end`. */
type Run = { at: number; end: number };

export function readExclusions(tokens: string[], menu?: Menu): Exclusions {
  const out: Exclusions = { rest: [], allergens: [], words: [], dishes: [], cuisines: [], places: [], spicy: false, meat: null, guessed: [], corrected: [], unread: [], unclear: [], assumed: [], used: false, found: false };
  const isMark = (t: string) => FORWARD.has(t) || EITHER.has(t) || BACK.has(t) || ALLERGIC.has(t) || HARM.has(t) || t === "free" || t === "_fine";
  const words = tokens.map((t) => (t.length < 5 || /^[@_]/.test(t) || isMark(t) || isFiller(t) || exactKind(t) || menu?.spell(t) ? t : CUES.find((c) => t[0] === c[0] && distance(fold(t), fold(c)) <= (c.length < 7 ? 1 : 2)) ?? t));
  const isContent = (t: string) => !isMark(t) && !isJoin(t) && !isEnd(t) && !isFiller(t);
  const isBreak = (t: string) => BREAK.has(t) || (isEnd(t) && t !== ":");

  const known = new Map<string, Thing | null>();
  const thing = (i: number): Thing | null => {
    if (!known.has(words[i])) known.set(words[i], lookUp(words[i], menu) ?? (menu ? null : { word: words[i], kind: "dish" }));
    return known.get(words[i])!;
  };
  const isAllergen = (i: number) => allergensOf(thing(i)?.word ?? "").length > 0;
  const isFood = (i: number) => thing(i)?.kind === "food";
  const span = (at: number, end: number) => Array.from({ length: Math.max(0, end - at + 1) }, (_, i) => at + i);
  const isName = (at: number, end: number, afterNo = false) => end > at && (menu ? menu.together(words.slice(at, end + 1)) : !isFood(end) && !(afterNo && isFood(at)));
  const runs: Run[] = [];
  words.forEach((w, i) => { if (isContent(w)) { if (runs.at(-1)?.end === i - 1) runs.at(-1)!.end = i; else runs.push({ at: i, end: i }); } });

  /* What is decided about each word. A word that is not in here is a wish. */
  const decided = new Set<number>();
  /** The only place where something is ruled out. */
  function exclude(i: number, sure: boolean, allergic = false) {
    if (decided.has(i)) return;
    decided.add(i);
    out.used = out.found = true;
    const t = thing(i);
    if (!t) { out.unread.push(words[i]); return; }
    if (t.from) out.corrected.push({ from: t.from, to: t.word });
    const allergens = [...allergensOf(t.word), ...(allergic && t.word === "paneer" ? ["dairy" as const] : [])];
    (sure ? out.allergens : out.guessed).push(...allergens);
    if (!sure) { out.unclear.push(t.word); return; }
    if (t.kind === "spice") out.spicy = true;
    else if (t.kind === "cuisine") out.cuisines.push(CUISINE_WORDS[t.word]);
    else if (t.kind === "place") out.places.push(t.word);
    else if (t.word === "veg") out.meat = "only";
    else if (t.word === "nonveg" || t.word === "meat") out.meat = "never";
    else if (t.kind === "diet") out.unread.push(`not ${t.word}`);
    else if (allergens.length === 0) {
      if (t.word.includes(" ")) out.dishes.push(t.word.split(" ")); else out.words.push(t.word);
      // The recipe table answers for the foods it knows. For the rest, only names show them.
      if (HIDDEN.has(t.word) && !isKnownFood(t.word)) out.unread.push(`${t.word} (only names were checked)`);
    }
    if (Object.hasOwn(ALSO_NAMED, t.word)) out.words.push(...ALSO_NAMED[t.word]);
  }
  const unclear = (list: number[]) => list.forEach((i) => exclude(i, false));
  function excludeName(at: number, end: number) {
    out.used = out.found = true;
    span(at, end).forEach((i) => decided.add(i));
    out.dishes.push(words.slice(at, end + 1));
  }
  /** A word by itself, not the "egg" of "egg biryani", that nothing was decided about. */
  const isLoose = ({ at, end }: Run, i: number) => !decided.has(i) && !(i > at && isName(i - 1, i)) && !(i < end && isName(i, i + 1));
  function isWished(run: Run) {
    let i = run.at - 1;
    while (i >= 0 && isFiller(words[i]) && !isBreak(words[i]) && !WISH.has(words[i])) i--;
    return WISH.has(words[i]);
  }
  const looseIn = (from: number, to: number, wished = false) => runs.filter((r) => r.at >= from && r.end <= to && (wished || !isWished(r))).flatMap((r) => span(r.at, r.end).filter((i) => isLoose(r, i)));

  /* ---------- lists ---------- */

  const isOne = (r: Run | undefined) => r !== undefined && r.at === r.end;
  function link(r: number): "and" | "or" | "comma" | null {
    if (!runs[r + 1]) return null;
    const gap = words.slice(runs[r].end + 1, runs[r + 1].at);
    if (gap.some((w) => isMark(w) || !(isJoin(w) || NEUTRAL.has(w)))) return null;
    return gap.some((w) => OR.has(w)) ? "or" : gap.some((w) => isJoin(w) && w !== ",") ? "and" : gap.includes(",") ? "comma" : null;
  }
  /** Rules out the start of a run. "no egg fried rice": without egg, or not that dish? */
  function excludeRun({ at, end }: Run, sure: boolean, allergic: boolean) {
    const all = span(at, end);
    if (isName(at, end, true)) {
      if (all.some(isFood)) unclear(all);
      if (!all.some(isAllergen)) excludeName(at, end); // in both readings nobody wants "chicken biryani" here
      return;
    }
    const first = all.find((i) => thing(i));
    all.filter((i) => i < (first ?? Infinity)).forEach((i) => exclude(i, true)); // unknown words are reported
    if (first === undefined) return;
    const last = span(first, end).findLast((i) => isName(first, i) && !span(first, i).some(isFood)) ?? first;
    if (last > first) excludeName(first, last); else exclude(first, sure && first === at, allergic);
    if (first > at) unclear(span(last + 1, end));
  }
  /** "no fish, rice and eggs": only a comma says that the list is a wish, so an allergen in it is unclear. */
  function restOfList(r: number) {
    for (; link(r); r++) unclear(looseIn(runs[r + 1].at, runs[r + 1].end).filter(isAllergen));
  }
  function forward(start: number, sure: boolean, allergic: boolean) {
    excludeRun(runs[start], sure, allergic);
    const kindAt = (r: number) => thing(runs[r].end)?.kind;
    for (let r = start; ; r++) {
      const next = runs[r + 1];
      let join = link(r);
      if (!join) return;
      const same = kindAt(r + 1) === kindAt(r);
      if (!isOne(next)) {
        if (join === "or" || (join === "and" && kindAt(r) === "dish" && isName(next.at, next.end))) { excludeRun(next, sure, allergic); continue; }
        if (!isName(next.at, next.end)) unclear(looseIn(next.at, next.end).filter((i) => join === "and" || isAllergen(i)));
        return; // "no peanuts and egg fried rice", "no peanuts, spicy chicken"
      }
      let to = r + 1; // "no dosa, idli or vada": the last join decides for the whole list, and three of a kind are a list
      while (join === "comma" && link(to) === "comma" && isOne(runs[to + 1])) to++;
      const after = join === "comma" && isOne(runs[to + 1]) ? link(to) : null;
      const alike = span(start, after ? to + 1 : to).every((k) => kindAt(k) === kindAt(start));
      const asked = ASKED.has(words[runs[to].end + 1]);
      if (after && (after === "or" || alike)) join = after;
      else if (join === "comma" && alike && to - start >= 2 && !asked) join = "and";

      const i = next.at, t = thing(i);
      if (!t || (t.kind === "diet" && t.word !== "nonveg")) return restOfList(r + 1);
      if (isAllergen(i)) exclude(i, sure && !(join === "comma" && asked), allergic);
      else if (join === "or" || (join === "and" && (same || t.word === "nonveg"))) exclude(i, sure, allergic);
      else if (join === "and") unclear([i]); // "no chicken and biryani"
      else { if (same && !asked) out.assumed.push(t.word); return restOfList(r + 1); }
    }
  }
  /** Reads towards the start: "nut and dairy free", "biryani egg nahi", "egg biryani nahi". */
  function backward(r: number, sure: boolean, how: "no" | "free" | "allergy") {
    const { at, end } = runs[r];
    const name = how === "no" ? span(at, end).find((i) => isName(i, end)) : undefined;
    if (name !== undefined) { excludeName(name, end); return; }
    exclude(end, sure, how === "allergy");
    let list = false;
    for (let k = r; k > 0 && isOne(runs[k]); k--) {
      const join = link(k - 1), i = runs[k - 1].end;
      list ||= join === "and" || join === "or";
      if (!join || !isLoose(runs[k - 1], i) || !(isAllergen(i) || (list && isOne(runs[k - 1]) && isFood(i) && how !== "free"))) return;
      exclude(i, sure && list, how === "allergy");
    }
  }

  /* ---------- one "no" after the other ---------- */

  const from = (i: number) => { while (i > 0 && !isBreak(words[i - 1])) i--; return i; };
  const upTo = (i: number) => { while (i < words.length - 1 && !isBreak(words[i + 1])) i++; return i; };
  const isSmall = (w: string | undefined) => w !== undefined && (w === ":" || isFiller(w)) && !isBreak(w) && !isMark(w);
  /** The run beside position i, if only small words are between. */
  const runBefore = (i: number) => { let j = i - 1; while (isSmall(words[j])) j--; return runs.findIndex((r) => r.end === j); };
  const runAfter = (i: number, stops: boolean) => { let j = i + 1; while (isSmall(words[j]) && !(stops && STARTS.has(words[j]))) j++; return runs.findIndex((r) => r.at === j); };

  for (let i = 0; i < words.length; i++) {
    const w = words[i], next = words[i + 1];
    if (w === "_fine") out.used = true;
    if (w === "celiac" || w === "coeliac") exclude(i, true);
    if (REDUCED.has(w)) {
      if (SPICY.has(next)) exclude(i + 1, true);
      else if (w === "kam" && SPICY.has(words[i - 1])) exclude(i - 1, true);
      else if (next !== undefined && isContent(next) && isFood(i + 1)) unclear([i + 1]);
    }
    if (w === "free" && next !== "delivery") {
      const r = runs.findIndex((x) => x.end === i - 1);
      if (r >= 0 && isFood(i - 1) && isLoose(runs[r], i - 1)) backward(r, true, "free");
    }
    const allergic = ALLERGIC.has(w), either = EITHER.has(w);
    if (!allergic && !either && !FORWARD.has(w) && !BACK.has(w)) continue;

    let last = i, sure = w !== "_maybe" && words[i - 1] !== "?"; // "not allergic to", "don't avoid": two of them make it unclear
    for (let j = i + 1; j < words.length && (FORWARD.has(words[j]) || EITHER.has(words[j]) || ALLERGIC.has(words[j]) || isSmall(words[j])); j++) if (!isSmall(words[j])) { last = j; sure = false; }
    const before = runBefore(words[i - 1] === "?" ? i - 1 : i); // "eggs? no": the question mark does not separate them
    const after = runAfter(last, either);
    const start = from(i), end = upTo(last), how = allergic ? "allergy" : "no";
    i = last;

    const backFirst = BACK.has(w) || (allergic && !/^(?::|to|of|from)$/.test(words[last + 1] ?? ""));
    const [near, far] = backFirst ? [before, after] : [after, before];
    const edge = far < 0 ? -1 : backFirst ? runs[far].at : runs[far].end; // the word of the far side that touches the "no"
    const touching = near < 0 ? -1 : backFirst ? runs[near].end : runs[near].at;
    const plain = near >= 0 && isFood(touching) && isLoose(runs[near], touching); // "eggs no nuts" is clear, "eggs no egg biryani" is not
    if (near >= 0 && !plain && !FORWARD.has(w) && edge >= 0 && isAllergen(edge) && isLoose(runs[far], edge)) {
      unclear([edge, ...span(runs[near].at, runs[near].end)]); // "eggs no rice": which of the two?
    } else if (near >= 0) {
      if (backFirst) backward(near, sure, how); else forward(near, sure, allergic);
    } else if (far >= 0 && backFirst) forward(far, sure, allergic);
    else if (far >= 0) {
      if (w !== "na" || (edge === last - 1 && !isName(runs[far].at, edge))) backward(far, sure, how); // "bhej do na" is only a "please"
    } else if (w !== "na") { // it stands alone: "peanuts? no. rice", or "no, eggs"
      const r = runs.findLast((x) => x.end < start), follows = runs.find((x) => x.at > end);
      if (r) unclear(span(r.at, r.end).filter((k) => !decided.has(k)));
      else if (follows && !isWished(follows)) unclear(looseIn(follows.at, follows.end).filter(isAllergen));
      if (allergic) out.unread.push(w);
    }
    // What else stands in the same part of the sentence: "no rice with egg", "peanuts and I do not get along".
    const understood = near >= 0 && thing(runs[near].at) !== null;
    if (w !== "na") unclear(looseIn(FORWARD.has(w) || understood ? last : start, end).filter(isAllergen));
  }

  /* ---------- words of harm, and a script that we cannot read ---------- */

  words.forEach((w, i) => {
    if (!HARM.has(w)) return;
    const [start, end] = [from(i), upTo(i)], r = runs.findLast((x) => x.end < start);
    const alone = r && !runs.some((x) => x.at >= start && x.end <= end); // "I like eggs, but they make me sick"
    unclear((alone ? looseIn(r.at, r.end, true) : looseIn(start, end)).filter(isFood));
  });
  if (words.some((w) => /[^\x00-\x7F]/.test(w)) && !words.some((w) => WISH.has(w))) unclear(looseIn(0, words.length).filter(isAllergen));

  out.rest = words.filter((w, i) => !decided.has(i) && !isMark(w));
  return out;
}
