import { MAX_QUANTITY } from "../config";
import type { Sort } from "../contracts";
import type { Allergen } from "./allergens";
import { markPhrases, readExclusions, type Menu } from "./negation";
import { ALIASES, CUISINE_WORDS, isEnd, isFiller, isJoin, set, singular, SPICY, type Cuisine } from "./query-words";

export { isFiller, words, type Cuisine } from "./query-words";
export type SearchRequest = {
  query?: string;
  restaurantName?: string;
  cuisine?: Cuisine;
  vegOnly?: boolean;
  sort?: Sort;
  minPrice?: number;
  maxPrice?: number;
  minRating?: number;
  maxEtaMinutes?: number;
  minSpice?: number;
  maxSpice?: number;
  limit?: number;
};

/** A request after its free text has been read. Everything the user ruled out is a hard filter. */
export type Reading = SearchRequest & {
  dishWords: string[];
  avoidAllergens: Allergen[];
  /** Left out to be safe, although the text does not clearly say so. */
  guessedAllergens: Allergen[];
  avoidWords: string[];
  avoidDishes: string[][]; // names that hold all of these words
  avoidCuisines: Cuisine[];
  /** Marks from the text that stand for restaurants: ruled out, and asked for. */
  avoidPlaces: string[];
  places: string[];
  jainOnly: boolean;
  meat: "only" | "never" | null;
  /** Numbers that are no quantity, limit or time, such as the 65 of "chicken 65". */
  numbers: string[];
  /** Parts of the query that ask for something we cannot check. */
  unread: string[];
  /** Words near an exclusion that could be meant either way. Foods among them are left out, nothing is searched for. */
  unclear: string[];
  /** Foods taken for a wish only because of a comma: "no fish, chicken". */
  assumed: string[];
  corrected: { from: string; to: string }[];
  /** True if the text rules anything out. */
  excludes: boolean;
  /** False if nothing in the query could be used. */
  used: boolean;
};

/** Every word of the dish names, and the most common other ones. Anything else in Hindi script is reported as not understood. */
const HINDI = new Map(Object.entries({
  पनीर: "paneer", बिरयानी: "biryani", चिकन: "chicken", मटन: "mutton", मछली: "fish", अंडा: "egg", अंडे: "egg", चावल: "rice", दाल: "dal",
  डोसा: "dosa", मसाला: "masala", इडली: "idli", सांभर: "sambar", सांबर: "sambar", वड़ा: "vada", थाली: "thali", पराठा: "paratha", छोले: "chole", भटूरे: "bhature",
  पाव: "pav", भाजी: "bhaji", पानी: "pani", पूरी: "puri", खिचड़ी: "khichdi", गुलाब: "gulab", जामुन: "jamun", नूडल्स: "noodles", चाट: "chaat",
  आलू: "aloo", भटूरा: "bhature", भेल: "bhel", बिरियानी: "biryani", बाउल: "bowl", बोल: "bowl", ब्राउनी: "brownie", बटर: "butter", मक्खन: "butter",
  चेट्टीनाड: "chettinad", चेट्टिनाड: "chettinad", चिक्की: "chikki", चिली: "chilli", चिल्ली: "chilli", चॉकलेट: "chocolate", चाकलेट: "chocolate", कोस्टल: "coastal", कॉम्बो: "combo", कोम्बो: "combo",
  क्रैब: "crab", केकड़ा: "crab", करी: "curry", कस्टर्ड: "custard", दाबेली: "dabeli", दोसा: "dosa", दम: "dum", एग: "egg", अण्डा: "egg", फिश: "fish", फ़िश: "fish", फ्राइड: "fried", फ्राईड: "fried",
  फ्रूट: "fruit", फ्राई: "fry", फ्राय: "fry", ग्रिल्ड: "grilled", हक्का: "hakka", हैदराबादी: "hyderabadi", जीरा: "jeera", जोश: "josh", कड़ाही: "kadai", कढ़ाई: "kadai", कड़ाई: "kadai", काठी: "kathi",
  कुंग: "kung", लार्ज: "large", लेमन: "lemon", मखनी: "makhani", मंचूरियन: "manchurian", मन्चूरियन: "manchurian", मेदु: "medu", मेदू: "medu", मिलेट: "millet", मैसूर: "mysore", पाओ: "pao", परांठा: "paratha",
  पीनट: "peanut", प्रॉन: "prawn", झींगा: "prawn", झींगे: "prawn", पुरी: "puri", क्विनोआ: "quinoa", किनोआ: "quinoa", रसमलाई: "rasmalai", रवा: "rava", रेगुलर: "regular", राइस: "rice", रोगन: "rogan", रोल: "roll",
  सलाद: "salad", शेज़वान: "schezwan", शेजवान: "schezwan", स्पेशल: "special", स्प्राउट्स: "sprouts", टिक्का: "tikka", उपमा: "upma", वडा: "vada", वेज: "veg", नॉनवेज: "nonveg",
  काजू: "cashew", बादाम: "almond", अखरोट: "walnut", पिस्ता: "pistachio", सोया: "soy", सोयाबीन: "soy", नट्स: "nuts", मेवा: "nuts", शेलफिश: "shellfish", लैक्टोज: "lactose", गेहूं: "wheat", डेयरी: "dairy", ग्लूटेन: "gluten", एलर्जी: "allergy",
  मत: "mat", डालना: "dalna", डालो: "dalna", से: "se", है: "hai", का: "ka", की: "ki", को: "ko", में: "mein", सबसे: "sabse", सस्ता: "sasta", सस्ती: "sasta", सस्ते: "sasta", महंगा: "mehenga", महंगी: "mehenga", खाना: "khana",
  मूंगफली: "peanut", दूध: "milk", तीखा: "spicy", कम: "kam", बिना: "bina", नहीं: "nahi", शाकाहारी: "veg", जैन: "jain",
  और: "aur", या: "ya", के: "ke", मुझे: "mujhe", चाहिए: "chahiye", एक: "ek", दो: "two",
}).map(([hindi, latin]) => [hindi.normalize("NFKC"), latin]));

/* ---------- limits ---------- */

const NUMBER = String.raw`(\d+(?:\.\d+)?)`;
const RUPEES = String.raw`(?:rs\.?|inr|rupees?|rupaye|bucks)`;
const AT_MOST = String.raw`(?:under|below|less than|within|up ?to|max(?:imum)?(?: of)?|at most|(?:not|no|nothing) (?:more than|over|above)|cheaper than|budget(?: is| of)?)`;
const AFTER_LIMIT = String.raw`(?:\s+(?:or less|max|tak|ke andar|se kam|mein|me)\b)?`;
const TIME = new RegExp(
  String.raw`(?:\b(?:in|by|under|below|less than|within|max(?:imum)?|at most|(?:not|no) (?:more|later|longer) than)\s+)?(?:\d+\s*(?:-|to)\s*)?` +
  String.raw`\b${NUMBER}\s*-?\s*(min(?:ute)?s?|hours?|hrs?)\b${AFTER_LIMIT}`, "g");
const PRICES = [
  new RegExp(String.raw`\b${AT_MOST}\s+${RUPEES}?\s*${NUMBER}\b(?!\s*(?:people|persons?|guests?|log|km|stars?|plates?))(?:\s*${RUPEES})?`, "g"),
  new RegExp(String.raw`\b${NUMBER}\s*${RUPEES}?\s+(?:or less|max|tak|ke andar|se kam)\b`, "g"),
];
const NOT_MONEY = String.raw`(?!\s*(?:people|persons?|guests?|friends?|log|km|stars?|rat(?:ed|ing)|plates?|portions?|pieces?|am|pm|baje)\b)`;
/** "not over 500" is a highest price and is read before this. */
const MINIMUM = new RegExp(String.raw`\b(?:over|above|more than|at least|minimum(?: of)?)\s+(${RUPEES}\s*)?${NUMBER}\b(\s*${RUPEES})?${NOT_MONEY}`, "g");
const FROM = new RegExp(String.raw`\b(?:starting )?(?:from|at)\s+(?:(${RUPEES}\s*)${NUMBER}|${NUMBER}(\s*${RUPEES}))(?=\s|$|[;,.!?])`, "g");
const UNREAD_MINIMUM = /\b(?:over|above|more than|at least|minimum)\s+\d+/g;
const NOT_LESS = new RegExp(String.raw`\b(?:(?:not|no) (?:less|cheaper) than|not (?:below|under))\s+(${RUPEES}\s*)?${NUMBER}\b(\s*${RUPEES})?${NOT_MONEY}`, "g");
const RANGE = new RegExp(String.raw`\b(between\s+)?(${RUPEES}\s*)?${NUMBER}\s*(?:${RUPEES}\s*)?(?:-|–|to|and|se)\s*(${RUPEES}\s*)?${NUMBER}\b(\s*${RUPEES}(?=\s|$|[;,.]))?${NOT_MONEY}`, "g");
/** Without a currency, a smaller number is more likely people, stars or plates. */
const SURELY_MONEY = 50;
/** "I do not want anything over 300" is the opposite of a lowest price. */
const AFTER_NO = /\b(?:(?:nothing|dont|never|avoid|skip|except)\b[^,;.!?]*|(?:no|not|without|cannot|cant)(?:\s+(?:any|anything|something|want|the|dish|dishes|food|items?|costing|priced|be|is))*\s*)$/;
const SORT_WORDS: [Sort, RegExp][] = [
  ["price_low_to_high", /\b(?:cheapest|lowest[ -]priced?|least (?:expensive|costly)|sabse sast[aei])\b/g],
  ["price_high_to_low", /\b(?:most (?:expensive|costly)|costliest|priciest|highest[ -]priced?|sabse mehe?ng[aei])\b/g],
  ["delivery_time", /\b(?:fastest|quickest|soonest)\b/g],
  ["rating", /\b(?:highest|best|top)[ -]rated\b/g],
];
const STATED_PRICE = [new RegExp(String.raw`\b${RUPEES}\s*${NUMBER}\b`, "g"), new RegExp(String.raw`\b${NUMBER}\s*${RUPEES}(?=\s|$|[;,.])`, "g")];

const COUNTED = set("people person guest friend family pax log plate portion serving piece");

/* ---------- reading ---------- */

/** One spelling per idea, so the rest can work word by word. */
function normalise(query: string): string {
  return markPhrases(query.normalize("NFKC").toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC")
    .replace(/[\u200c\u200d]/g, "").replace(/\u0901/g, "\u0902").replace(/[\u0964\u0965]/g, " . ").replace(/[\u0966-\u096f]/g, (digit) => String(digit.charCodeAt(0) - 0x966))
    .replace(/[\u0900-\u097F]+/g, (word) => ` ${HINDI.get(word) ?? word} `)
    .replace(/['’](ll|d|ve|re|m|s)\b/g, (_, end: string) => ({ ll: " will", d: " would", ve: " have", re: " are", m: " am" })[end] ?? "")
    .replace(/['’]/g, "").replace(/\bno (?:thanks|thank you|thankyou)\b/g, "no").replace(/₹/g, " rs ").replace(/(\d),(?=\d\d)/g, "$1").replace(/\bw\/o\b/g, "without").replace(/\s+/g, " "))
    .replace(/([a-z])[-‐–]+(?=[a-z])/g, "$1 ")
    .replace(/\bnon ?veg(?:etarian|gie)?\b/g, "nonveg").replace(/\b(?:pure )?veg(?:etarian|etable|gie)?s?\b/g, "veg")
    .replace(/\beggless\b/g, "no egg").replace(/\bmeatless\b/g, "no meat")
    .replace(/\bshell fish\b/g, "shellfish").replace(/\btree nuts?\b/g, "tree_nut").replace(/\bpeanut butter\b/g, "peanut").replace(/\bground nuts?\b/g, "groundnut")
    .replace(/\b(cashew|almond|walnut|pistachio) nuts?\b/g, "$1").replace(/\bmedium spic[ye]\b/g, "medium_spicy").replace(/\bsweet (?:and|&|n) sour\b/g, "sour")
    .replace(/\b(south|north) indian\b/g, "$1_indian").replace(/\bstreet food\b/g, "street_food")
    .replace(/\bhalf (?:an )?hour\b/g, "30 minutes").replace(/\b(?:an|one) hour\b/g, "60 minutes");
}

/** Turns the free text into filters. Arguments win over the text, except that nothing lifts an exclusion. */
export function interpret(request: SearchRequest, menu?: Menu): Reading {
  const out: Reading = {
    ...request, dishWords: [], avoidAllergens: [], guessedAllergens: [], avoidWords: [], avoidDishes: [], avoidCuisines: [], avoidPlaces: [], places: [],
    jainOnly: false, meat: null, numbers: [], unread: [], unclear: [], assumed: [], corrected: [], excludes: false, used: false,
  };
  let text = normalise(request.query ?? "");
  let used = false;
  let fromTextSort: Sort | undefined;

  text = text.replace(TIME, (_, amount: string, unit: string) => {
    if (Number(amount) > 0) { out.maxEtaMinutes ??= Math.ceil(Number(amount) * (unit.startsWith("h") ? 60 : 1)); used = true; }
    return " ; ";
  });
  const price = (_: string, amount: string) => {
    if (Number(amount) > 0) { out.maxPrice ??= Number(amount); used = true; }
    return " ; ";
  };
  const isMoney = (amount: string, ...currency: (string | undefined)[]) => Number(amount) >= SURELY_MONEY || (Number(amount) > 0 && currency.some(Boolean));
  text = text.replace(RANGE, (phrase: string, between: string | undefined, a: string | undefined, low: string, b: string | undefined, high: string, c: string | undefined, at: number, all: string) => {
    if (!(between || a || b || c) || !isMoney(low, a, b, c) || Number(low) > Number(high)) return phrase;
    if (AFTER_NO.test(all.slice(0, at))) { out.unread.push(phrase.trim()); return " ; "; }
    out.minPrice ??= Number(low);
    out.maxPrice ??= Number(high);
    used = true;
    return " ; ";
  });
  const least = (phrase: string, a: string | undefined, amount: string, b: string | undefined, at: number, all: string) => {
    if (!isMoney(amount, a, b) || AFTER_NO.test(all.slice(0, at))) out.unread.push(phrase.trim());
    else { out.minPrice ??= Number(amount); used = true; }
    return " ; ";
  };
  text = text.replace(NOT_LESS, least)
    .replace(FROM, (phrase, a: string | undefined, x: string | undefined, y: string | undefined, b: string | undefined, at: number, all: string) => (/^at/.test(phrase) ? phrase : least(phrase, a, x ?? y!, b, at, all)));
  for (const pattern of PRICES) text = text.replace(pattern, price);
  text = text.replace(MINIMUM, least).replace(UNREAD_MINIMUM, (phrase) => { out.unread.push(phrase); return " ; "; });
  for (const [sort, pattern] of SORT_WORDS) {
    text = text.replace(pattern, (phrase: string, at: number, all: string) => {
      if (/\b(?:no|not|dont|without)(?: want)?(?: the)?\s*$/.test(all.slice(0, at)) || (fromTextSort && fromTextSort !== sort)) out.unread.push(phrase);
      else { fromTextSort = sort; used = true; }
      return " ; ";
    });
  }
  out.sort ??= fromTextSort;
  for (const pattern of STATED_PRICE) text = text.replace(pattern, price);

  const tokens = (text.match(/@p\d+|[a-z0-9_]+|[,;&+/.:!?]|[^\s\x00-\x7F]+/g) ?? []).map(singular).map((t) => (Object.hasOwn(ALIASES, t) ? ALIASES[t] : t));

  const no = readExclusions(tokens, menu);
  used ||= no.used;
  out.excludes = no.found;
  out.avoidAllergens.push(...no.allergens);
  out.guessedAllergens = [...new Set(no.guessed)];
  out.meat = no.meat;
  Object.assign(out, { avoidWords: no.words, avoidDishes: no.dishes, avoidCuisines: no.cuisines, avoidPlaces: no.places, unclear: no.unclear, assumed: no.assumed, corrected: no.corrected });
  out.unread.push(...no.unread);

  let fromText: Cuisine | undefined;
  let more = false, mild = false, medium = false;
  for (const [i, token] of no.rest.entries()) {
    if (/^\d+$/.test(token) && Number(token) > MAX_QUANTITY && !COUNTED.has(no.rest[i + 1])) { out.numbers.push(token); continue; }
    if (isJoin(token) || isEnd(token) || isFiller(token)) continue;
    if (/[^\x00-\x7F]/.test(token)) { out.unread.push(token); continue; }
    used = true;
    if (token.startsWith("@")) out.places.push(token);
    else if (SPICY.has(token)) more = true;
    else if (token === "mild") mild = true;
    else if (token === "medium_spicy") medium = true;
    else if (token === "veg") out.vegOnly = true;
    else if (token === "vegan") { out.vegOnly = true; out.avoidAllergens.push("dairy", "egg"); }
    else if (token === "jain") out.jainOnly = true;
    else if (token === "nonveg" || token === "meat") out.meat = "only";
    else if (token === "eggetarian") out.meat = "never";
    else if (Object.hasOwn(CUISINE_WORDS, token)) {
      const cuisine = CUISINE_WORDS[token];
      if (fromText && fromText !== cuisine) out.unread.push(token.replace("_", " ")); // only one cuisine can be searched
      fromText ??= cuisine;
      out.cuisine ??= cuisine;
    }
    else out.dishWords.push(token);
  }
  if (request.minSpice === undefined && request.maxSpice === undefined) {
    if (no.spicy || mild) out.maxSpice = 2;
    else if (medium) { out.minSpice = 2; out.maxSpice = 3; }
    else if (more) out.minSpice = 3;
  }
  out.used = used;
  out.avoidAllergens = [...new Set(out.avoidAllergens)];
  return out;
}
