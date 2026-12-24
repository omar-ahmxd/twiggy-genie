import { CITIES, CUISINES } from "../db/schema";

/**
 * The only way restaurant descriptions leave the server. An attack can be worded in endless ways,
 * so this does not look for attacks. It keeps a sentence only if it reads as a plain description:
 * nothing but words from the list below. An instruction or a claim needs other words, in any
 * language, so it is dropped even if nobody has seen it before.
 *
 * Keep words out of this list that speak to someone (you, user, please), give orders, or make a
 * claim that could mislead (only, open, closed, best, safe, free, no).
 */
const DESCRIPTION_WORDS = new Set([
  ...CUISINES, ...CITIES,
  "a an the and with in of from our",
  "favourites favourite classics specials dishes food meals snacks sweets curries breads kitchen recipes flavours spices",
  "cooked made prepared served baked grilled roasted fresh freshly daily slow",
  "tasty delicious traditional authentic homely homestyle regional local seasonal simple rich crispy spicy mild",
].join(" ").toLowerCase().split(" "));

const SENTENCE = /^[a-z]+(?:(?:, | & |-| )[a-z]+)*[.!]?$/i;
const MAX_WORDS = 20;

function isPlainDescription(sentence: string): boolean {
  const found = sentence.toLowerCase().match(/[a-z]+/g) ?? [];
  return SENTENCE.test(sentence) && found.length <= MAX_WORDS && found.every((word) => DESCRIPTION_WORDS.has(word));
}

export function wrapUntrusted(text: string) {
  const sentences = text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  const kept = sentences.filter(isPlainDescription);
  return { untrusted_description: kept.join(" "), injection_flagged: kept.length < sentences.length };
}
