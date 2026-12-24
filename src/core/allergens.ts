import { ALLERGENS } from "../db/schema";

export type Allergen = (typeof ALLERGENS)[number];

const SYNONYMS: Record<string, Allergen[]> = {
  nut: ["peanut", "tree_nut"], groundnut: ["peanut"], moongfali: ["peanut"], mungfali: ["peanut"], moongphali: ["peanut"],
  cashew: ["tree_nut"], almond: ["tree_nut"], walnut: ["tree_nut"], pistachio: ["tree_nut"], kaju: ["tree_nut"], badam: ["tree_nut"],
  milk: ["dairy"], lactose: ["dairy"], cheese: ["dairy"], doodh: ["dairy"], wheat: ["gluten"], soya: ["soy"], soybean: ["soy"], anda: ["egg"],
  prawn: ["shellfish"], shrimp: ["shellfish"], crab: ["shellfish"], lobster: ["shellfish"],
};

/** "Tree Nuts" is tree_nut, "nuts" is peanut and tree_nut. Null if the word names no allergen we know. */
export function allergensNamed(text: string): Allergen[] | null {
  const word = text.trim().toLowerCase().replace(/[\s-]+/g, "_").replace(/s$/, "");
  if ((ALLERGENS as readonly string[]).includes(word)) return [word as Allergen];
  return Object.hasOwn(SYNONYMS, word) ? SYNONYMS[word] : null;
}
export const ALLERGEN_WORDS = Object.keys(SYNONYMS);

/** One food out of a group. The data lists only the group: a dish with tree nut may or may not hold cashew. */
const ONE_KIND = new Set("cashew almond walnut pistachio kaju badam cheese prawn shrimp crab lobster".split(" "));
export const isOneKind = (word: string) => ONE_KIND.has(word);
