import { CUISINES } from "../db/schema";
import type { Restaurant } from "./types";

export type Cuisine = Restaurant["cuisine"];

export const singular = (word: string) => (word.length > 3 && !word.endsWith("ss") ? word.replace(/s$/, "") : word);
export const words = (text: string) => (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).map(singular);

/* ---------- word lists ---------- */

/** Query words arrive without a plural s, so the lists need the same: "minus" is looked up as "minu". */
export const set = (text: string) => new Set(text.split(" ").map(singular));
const FILLER = new Set(words(
  "a an the some any something anything whatever i im am is are be it they we you me my us this that which who to of for at from on in with by and please " +
  "want need like have has had having get give show find order bring send deliver delivery delivered arrive arrives make do can could would will should " +
  "eat eating craving hungry feel feeling recommend recommended suggest food foods dish dishes meal meals item items product products option options " +
  "lunch dinner breakfast brunch snack snacks restaurant restaurants place places outlet hotel shop home house office near nearby around here there today tonight now " +
  "but then ok okay rush hurry rated top nice good great best tasty yummy delicious light fresh quick fast cheap really very too so much more extra also just not_only under below within max maximum less than budget " +
  "what whats how much many tell there cost costs costing price priced prices rupee starting " +
  "contain contains containing include including added add put person persons people guest guests friend friends family pax plate plates portion portions serving servings piece pieces " +
  "all every everything love prefer enjoy stand tolerate digest handle consume take touch fan big into keen interested whatsoever completely totally strictly absolutely definitely " +
  "severe severely serious seriously known disease ingredient ingredients stuff kind kinds type types because since so if available only cafe kitchen other cuisine cuisines sorry sure daily wait " +
  "one two three four five six seven eight nine ten twelve dozen couple " +
  "as possible low hard dying anywhere town raining bhej bhejna bhookh lagi genie id ive ill let lets well way day days week month hi hey hello thanks thank maybe how about would great where when while after before during " +
  "mother father mom mum dad mummy papa parents wife husband son daughter brother sister kid child children baby boss colleague partner girlfriend boyfriend team everyone " +
  "birthday anniversary party celebration starving mood fancy usual favourite favorite treat surprise miss lekin magar bilkul " +
  "kuch khana chahiye mujhe hume humko ka ki ke ko mein se hai ho ek teen log wala wali kar karo karna kha khao khilao mangwao daalna de dalna daalo dalo daale dale milana daal_do bhai yaar accha acha achha zyada jyada kam aaj abhi",
));
export const SPICY = set("spicy spice hot teekha tikha teekhi tikhi mirch mirchi masaledar");
export const AND = set("and aur , & + plus");
export const OR = set("or nor ya /");
export const isJoin = (t?: string) => t !== undefined && (AND.has(t) || OR.has(t));
export const isEnd = (t?: string) => t === undefined || /^[;.:!?]$/.test(t);
export const isFiller = (t: string) => FILLER.has(t) || /^(?:\d+x?|x\d*)$/.test(t);

export const CUISINE_WORDS: Record<string, Cuisine> = {
  ...Object.fromEntries(CUISINES.filter((c) => c !== "Biryani").map((c) => [singular(c.toLowerCase().replace(" ", "_")), c])), // biryani is a dish word
  sweet: "Desserts", mithai: "Desserts", meetha: "Desserts",
};
export const ALIASES: Record<string, string> = {
  murg: "chicken", murgh: "chicken", ande: "egg", anda: "egg", gosht: "mutton", machli: "fish", machhli: "fish", chawal: "rice", shrimp: "prawn",
  shakahari: "veg", mansahari: "nonveg", eggitarian: "eggetarian",
};
