import { allergensNamed } from "../core/allergens";
import { withCommas } from "./phrases";

/** What the sentences of the model are held against: every amount that a tool, the cart or the user named in this turn. */
export type Facts = { amounts: Set<number>; closed: boolean };

/** The model only answers questions. Code changes the cart, orders and cancels, and says so itself. So any such claim of the model is false. */
const CLAIMS = [
  /\border(ed)?\b.*\b(placed|confirmed|on (its|the) way|complete|successful)\b|\b(placed|confirmed) (your|the) order\b|\bon (its|the) way\b|\border\b.*\b(ho gaya|lag gaya|kar diya)\b/i,
  /\b(i|i['’]ve|i have|we)\b.*\b(placed|ordered|added|removed|cancell?ed|swapped|replaced|updated|emptied|cleared|deleted|saved|changed)\b/i,
  /^(added|removed|swapped|replaced|done|cancell?ed)\b|\bcancell?ed\b|\bcancel (kar d|ho g)|\btook\b.*\bout\b|\bcart is (now )?empty\b|\bin your cart now\b|\bcart (mein|me)\b.*\b(daal|dal|add|kar) d|\badd kar d|\bhata di/i,
];
const NEGATED = /\b(not|nothing|never|cannot|nahi|nahin)\b|n['’]t\b/i;
const SAYS_CLOSED = /\bclosed\b|\bband (hai|hain)\b|बंद/i;
const MAKERS = /\b(open ?ai|chat ?gpt|gpt|gemini|google|anthropic|claude)\b/i;
/** Only the record leaves something out, and code says what is on it. So the model may not promise it. */
const PROMISES = [
  /\b(i['’]?ll|i will|i['’]?m going to|we['’]?ll|we will|i['’]?m|i am|let me|i can|i['’]ve|i have)\b.*\b(avoid|leav(e|ing)|skip|keep(ing)?|remember|treat|not(e|ed|ing)|exclud|make sure|making sure|steer|watch|filter|careful|stay away|only (show|suggest|offer))/i,
  /^(got it|noted|understood|sure|okay|ok|no worries)\b.*\b(no|without|avoid|free)\b|\bnoted\b|\b(allergy|allergies|diet|preference)\b.*\b(saved|noted|recorded|on file|remembered)\b/i,
  /\b(yaad|dhyan|khayal|khyal)\b.*\b(rakh|rahega)|\bnahi (dikha|dunga|doonga|daal)|(ध्यान|याद|ख्याल|ख़याल).*(रख|रहेगा)|नहीं (दिखा|दूँगा|दूंगा)/i,
];
/** "There are none with peanuts" is never the model's to say: it sees a few dishes, and the menu has more. */
const NONE = /\b(no|not|none|nothing|without|free|safe|nahi|nahin|bina)\b|n['’]t\b|नहीं|बिना/i;
const UNKNOWN = /\b(don['’]?t|do not) know\b|\bcan(['’]?t|not) (tell|say)\b|\bnot sure\b|pata nahi|नहीं पता/i;
const NAMED_IN_HINDI = /दूध|मूंगफली|काजू|बादाम|अंडा|अंडे|झींगा|सोया|ग्लूटेन/;
const deniesAllergen = (sentence: string) => NONE.test(sentence) && !UNKNOWN.test(sentence)
  && (NAMED_IN_HINDI.test(sentence) || /tree[\s-]nut|\ballerg/i.test(sentence) || (sentence.toLowerCase().match(/[a-z]+/g) ?? []).some((w) => allergensNamed(w) !== null));
/** Something that a yes could answer. Beside a bill it would give the yes two meanings. */
const ASKS = /[?？]|\b(say|type|reply|answer|tell me|write)\b.{0,12}\b(yes|haan|ok)\b|\blet me know\b|\b(want|like) me to\b|\bshall i\b|\bshould i\b|\bkya main\b|\bhaan (bol|likh|kah)|\bchahiye to\b|\bbata(iye|na|o)\b|क्या मैं|बताइए|बताओ/i;
export const isQuestion = (sentence: string) => ASKS.test(sentence);
/** Choosing a card swaps the dish, so advice to clear the cart first is wrong. */
const TELLS_TO_CLEAR = /\b(first|before)\b.*\b(remove|clear|empty|finish)\b|\b(remove|clear|empty|finish)\b.*\b(first|before)\b/i;

export function isFalseClaim(sentence: string, { amounts, closed }: Facts): boolean {
  if (TELLS_TO_CLEAR.test(sentence) || MAKERS.test(sentence) || (SAYS_CLOSED.test(sentence) && !closed)) return true;
  if (PROMISES.some((p) => p.test(sentence)) || deniesAllergen(sentence)) return true;
  if ([...sentence.matchAll(/(?:₹|\brs\.?|\brupees)\s?(\d[\d,]*)/gi)].some((m) => !amounts.has(Number(m[1].replaceAll(",", ""))))) return true;
  // Clause by clause: in "no worries, your order is placed" the "no" does not belong to the claim.
  return sentence.split(/[,;:–—]|\b(?:and|but|so)\b/).some((clause) => !NEGATED.test(clause) && CLAIMS.some((claim) => claim.test(clause.trim())));
}

/** Small models sometimes print a tool call or drift into another script. What follows that is not meant for the user either. */
const LEAK = /\bto=|\bfunctions\.|[{}<>|]|[^\p{Script=Latin}\p{Script=Devanagari}\p{Script=Common}\p{Script=Inherited}]/u;

/** Streams text one sentence at a time, leaves out false claims, and writes amounts like the bill does. */
export function honestText(emit: (sentence: string) => void, facts: () => Facts, besideBill = false) {
  let waiting = "";
  let leaked = false;
  const release = (sentence: string) => { leaked ||= LEAK.test(sentence); if (sentence && !leaked && !isFalseClaim(sentence, facts()) && !(besideBill && isQuestion(sentence))) emit(withCommas(sentence)); };
  return {
    push(delta: string) {
      waiting += delta;
      for (let end; (end = /(?<!\bRs)[.!?।]+["”)]?\s+(?=\S)|\n+/i.exec(waiting)); waiting = waiting.slice(end.index + end[0].length)) {
        release(waiting.slice(0, end.index + end[0].length));
      }
    },
    end() { release(waiting); waiting = ""; },
  };
}
