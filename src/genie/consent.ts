import { MAX_RUPEES } from "../config";
import { amountsIn, inDigits, plain } from "./numbers";

/*
 * What counts as a yes, and which whole messages are plain commands. No model is asked: every word must be in a closed
 * list, and one of them must be clear. A word that is not listed could be a change, a condition or a "no", so it makes the
 * whole answer doubtful, and Genie shows the bill again.
 */

/** Lower case, commas as spaces, and at most one closing mark. "yes?", "ok..." and "yes and" stay what they are. */
const tidy = (text: string) => plain(text).trim().toLowerCase().replaceAll("’", "'").replace(/[\u{1F3FB}-\u{1F3FF}\uFE0F]/gu, "")
  .replace(/(🙏|👍|✅|👌|😊|🙂)/gu, " $1 ").replace(/[\s,]+/g, " ").trim().replace(/ ?(?:!+|\.|।)( (?:🙏|👍|✅|👌|😊|🙂))*$/u, "$1").trim();
const phrases = (text: string) => text.split("|").map((phrase) => tidy(phrase));

/** Enough alone, but too weak to carry other words: "ok thanks" may mean "ok, that is all". */
const BARE = new Set(phrases("ok|okay|theek hai|thik hai|ठीक है"));
const YES = phrases(
  "yes|yeah|yep|yup|yea|sure|confirm|confirmed|of course|definitely|absolutely|go ahead|go for it|do it|proceed|haan|han|haa|haanji|hanji|ji|bilkul|" +
  "kar do|kardo|kar dijiye|confirm karo|confirm kar do|confirm kardo|haan karo|हाँ|हाँ जी|जी|बिल्कुल|कर दो|कर दीजिए|👍",
);
/** Harmless beside a yes. No numbers, no dishes, no "and", "but", "if", "not", "do" (two) or "right" ("yeah right"). */
const FILLER = phrases(
  "ok|okay|please|plz|pls|plss|thanks|thank you|fine|good|great|perfect|done|looks|sounds|correct|that's|that|this|it's|it|is|i|i'm|am|the|my|now|right now|for me|want|would|like|to|with|all|" +
  "sahi|sahi hai|yahi|yahi chahiye|theek lag raha hai|sahi lag raha hai|that's right|that is right|सही|सही है|यही चाहिए|" +
  "bro|bhai|bhaiya|yaar|sir|na|theek hai|thik hai|abhi|jaldi|jaldi se|toh|chalo|chalega|भाई|प्लीज|अभी|ठीक है|🙏|✅|👌|😊|🙂",
);
const ORDER = phrases(
  "place|place it|place the order|place my order|place order|go ahead and place|go ahead and order|order it|order this|order now|ok order|book it|order karo|order kar do|order kardo|order kar dijiye|order laga do|" +
  "kar do order|mangwa do|manga do|mangwao|bhej do|laga do|ऑर्डर करो|ऑर्डर कर दो|मंगवा दो|भेज दो",
);
const RAISE = phrases("raise it|raise my limit|raise the limit|increase it|increase my limit|badha do|बढ़ा दो");
const REMOVE = phrases("remove it|remove them|take it out|hata do|हटा दो");
const LEAVE_OUT = phrases("leave it out|leave them out|hata do|mat dalna");
const EMPTY = phrases("empty it|empty my cart|clear it|khaali kar do|खाली कर दो");
const CANCEL = phrases("cancel|cancel it|cancel my order|cancel the order|cancel kar do|कैंसल कर दो");
const NO = new Set(phrases("no|nope|nah|no thanks|no thank you|nahi|nahin|na|ji nahi|nahi nahi|no no|no keep it|keep it|nahi rehne do|rehne do|नहीं|जी नहीं|रहने दो"));

/** Reads the text as a chain of known phrases, longest first. `clear` are the ones that must be there, `extra` are more harmless words. */
function isChain(text: string, clear: string[], extra: string[]): boolean {
  let rest = tidy(text);
  const known = [...clear.map((phrase) => ({ phrase, yes: true })), ...extra.map((phrase) => ({ phrase, yes: false }))].sort((a, b) => b.phrase.length - a.phrase.length);
  let sure = false;
  if (/ (hai|है) (na|ना)$/.test(rest)) return false; // "sahi hai na" is a question
  while (rest) {
    rest = rest.replace(/^y+e+s+(?= |$)/, "yes").replace(/^ha+n+(?= |$)/, "haan");
    const next = known.find(({ phrase }) => rest === phrase || rest.startsWith(`${phrase} `));
    if (!next) return false;
    sure ||= next.yes;
    rest = rest.slice(next.phrase.length).trim();
  }
  return sure;
}
const agrees = (text: string, clear: string[], extra: string[] = []) => text.length < 200 && (BARE.has(tidy(text)) || isChain(text, clear, [...FILLER, ...extra]));

/** A yes to a bill. The name of the only dish on it may be repeated: "yes, order the masala dosa". */
export const isPlainYes = (text: string, onlyDish = "") =>
  agrees(text, [...YES, ...ORDER], ["order", ...(tidy(onlyDish).match(/[a-z]{3,}/g) ?? []).filter((w) => !/^(not|without|only|extra|and)$/.test(w))]);
export const agreesToRaise = (text: string) => agrees(text, [...YES, ...RAISE]);
export const agreesToRemove = (text: string) => agrees(text, [...YES, ...REMOVE]);
export const agreesToEmpty = (text: string) => agrees(text, [...YES, ...EMPTY]);
export const agreesToCancel = (text: string) => agrees(text, [...YES, ...CANCEL]);
export const agreesToLeaveOut = (text: string) => agrees(text, [...YES, ...LEAVE_OUT]);
/** To take back an allergy or a diet. */
export const agreesToAllow = (text: string) => agrees(text, YES);
export const isPlainNo = (text: string) => NO.has(tidy(text));
export const isSame = (a: string, b: string) => tidy(a) === tidy(b);

/* ---------- whole messages that are commands, and nothing else ---------- */

const POLITE = phrases("ok|okay|please|plz|pls|now|bhai|hey|no|yes|can you|could you|again|just|right now|abhi|ji");
const isCommand = (text: string, commands: string[]) => text.length < 100 && isChain(text, commands, POLITE);
/** "Can you empty the basket?" is a request, and "empty my cart?" is not. */
const politely = (text: string) => (/^\s*(can|could) you\b/i.test(text) ? text.replace(/\?\s*$/, "") : text);
const CANCEL_COMMANDS = phrases("cancel my order|cancel the order|cancel order|cancel this order|order cancel karo|order cancel kar do|mera order cancel karo|mera order cancel kar do|मेरा ऑर्डर कैंसल कर दो|ऑर्डर कैंसल कर दो");
const EMPTY_COMMANDS = phrases(
  "empty my cart|empty the cart|empty cart|empty the basket|empty my basket|clear my cart|clear the cart|clear cart|clear my basket|remove everything|delete everything|remove everything from my cart|remove everything from the cart|" +
  "delete everything from my cart|get rid of it all|get rid of everything|start over|cart saaf karo|cart saaf kar do|mera cart khali karo|" +
  "cart khaali karo|cart khaali kar do|cart khali karo|cart khali kar do|mera cart khaali karo|mera cart khaali kar do|mera cart khali kar do|sab hata do|sab hatao|sab kuch hata do|कार्ट खाली करो|कार्ट खाली कर दो|मेरा कार्ट खाली कर दो|कार्ट साफ करो|कार्ट साफ कर दो|सब हटा दो|सब कुछ हटा दो",
);
const SHOW_COMMANDS = phrases(
  "show my order|show my cart|show me my order|show me my cart|show the cart|show the bill|show cart|show bill|show my bill|show me the bill|show me my order again|my cart|my order|my bill|view cart|view my cart|" +
  "what's in my cart|what is in my cart|review my order|review my cart|recap my cart|recap my order|can i see the bill|can i see my cart|what did i order|what's my total|what is my total|cart dikhao|mera cart dikhao|mera order dikhao|order dikhao|bill dikhao|cart dikha do|मेरा कार्ट दिखाओ|मेरा ऑर्डर दिखाओ|कार्ट दिखाओ|बिल दिखाओ",
);
export const isCancelCommand = (text: string) => isCommand(text, CANCEL_COMMANDS);
export const isEmptyCommand = (text: string) => isCommand(politely(text), EMPTY_COMMANDS);
export const isShowCommand = (text: string) => isCommand(text.replace(/\?\s*$/, ""), SHOW_COMMANDS);

const AMOUNT_WORDS = /^(?:(?:ok|okay|yes|yeah|sure|fine|good|is|make|it|go|up|to|with|under|max|limit|budget|my|the|raise|increase|set|change|of|then|now|please|rs|inr|rupees|rupaye|each|per|plate|cap|ceiling|from|here|on|onwards|i|i'm|am|raising|increasing|setting|let|me|you|can|spend|instead|today|as|haan|ab|se|aaj|hai|hain|rakho|rakh|rakhna|ji|chalo|ko|kar|karo|do|badha|tak|meri|mera)(?![\p{L}\p{M}])|मेरी|मेरा|अब|से|है|रखो|कर|लिमिट|बजट|को|तक|कर|दो|बढ़ा|रुपये|[\s.,!₹])*$/iu;
/** Said about oneself, and as a plain statement. "What if", "not", "was", another person or a question mark hold words or signs that are not listed. */
const LIMIT = /\b(limit|budget|cap|ceiling)\b|लिमिट|बजट/i;
const FROM = /\bfrom (?:₹|rs\.? ?)?\d[\d,]* (?=to\b)/i;
/** "600", "ok 600 is fine", "raise my limit to 600": an amount and no other word that could change the meaning. */
export type OwnLimit = { amount: number; each: boolean; command: boolean; /** "My limit is 400" and "under 400" name a limit for the order, and do not raise the one per dish. */ order: boolean };
export function onlyLimit(text: string): OwnLimit | null {
  if (text.length > 100) return null;
  const clean = inDigits(text.replace(FROM, ""));
  const amounts = amountsIn(clean).filter((n) => n >= 30);
  const rest = plain(clean).replace(/\d[\d,]*/, " ");
  if (amounts.length !== 1 || !AMOUNT_WORDS.test(rest)) return null;
  const each = /\b(each|per plate)\b/i.test(rest);
  return {
    amount: Math.min(amounts[0], MAX_RUPEES), each, order: !each && (LIMIT.test(rest) || /\b(under|max)\b/i.test(rest)) && !/\b(raise|increase|badha)\b|बढ़ा/i.test(rest),
    command: LIMIT.test(rest) || /\b(let me|i can|you can|i'll) (spend|go)\b/i.test(rest),
  };
}
