/* Turns number words into digits, in English, Hinglish and Hindi, so that code can check an amount that the model has read against the words. */

const list = (text: string): [string, number][] => text.split(" ").map((pair) => { const [words, value] = pair.split("="); return [words, Number(value)]; });
const table = (text: string) => new Map(list(text).flatMap(([words, value]) => words.split("|").map((word) => [word, value] as const)));

const NUMBERS = table(
  "one|ek|एक=1 two|do|दो=2 three|teen|तीन=3 four|char|chaar|चार=4 five|panch|paanch|पांच=5 six|che|chhe|chhah|छह|छः|छे=6 seven|saat|सात=7 eight|aath|आठ=8 nine|nau|नौ=9 " +
  "ten|das|दस=10 eleven|gyarah|ग्यारह=11 twelve|barah|बारह=12 thirteen|terah|तेरह=13 fourteen|chaudah|चौदह=14 fifteen|pandrah|पंद्रह|पन्द्रह=15 sixteen|solah|सोलह=16 seventeen|satrah|सत्रह=17 eighteen|atharah|अठारह=18 nineteen|unnis|उन्नीस=19 " +
  "twenty|bees|बीस=20 pachees|pachis|पच्चीस=25 thirty|tees|तीस=30 paintees|पैंतीस=35 forty|chalis|chaalis|चालीस=40 paintalis|पैंतालीस=45 fifty|pachas|pachaas|पचास=50 pachpan|पचपन=55 " +
  "sixty|साठ=60 painsath|पैंसठ=65 seventy|sattar|सत्तर=70 pachhattar|pachattar|पचहत्तर=75 eighty|assi|अस्सी=80 pachasi|पचासी=85 ninety|nabbe|नब्बे=90 pachanve|पचानवे=95 ninyanve|निन्यानवे=99",
);
const FRACTIONS = table("dedh|dedhh|डेढ=1.5 dhai|dhaai|adhai|ढाई|अढाई=2.5");
const SHIFTS = table("sava|sawa|सवा=0.25 sadhe|saadhe|sade|saade|साढे=0.5 paune|पौने=-0.25");
const MULTIPLIERS = table("hundred|sau|सौ=100 thousand|hazaar|hazar|hajar|hajaar|हजार=1000 lakh|lac|लाख=100000");
const ROUND = new Set([30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 99]);

/** What a single word or number stands for, or 0. */
export const isNumberWord = (word: string) => { const w = plain(word.trim().toLowerCase()); return /^\d+$/.test(w) ? Number(w) : NUMBERS.get(w) ?? 0; };
/** One spelling for Hindi letters that can be typed in two ways, and ASCII digits. */
export const plain = (text: string) => text.normalize("NFD").replaceAll("\u093C", "").normalize("NFC").replaceAll("ँ", "ं")
  .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966));

/** Every number that code can read in the text, in the order in which it stands there. */
export const amountsIn = (text: string) => (inDigits(text).match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((n) => Number(n.replaceAll(",", "")));

/** The same text with its amounts in digits: "teen sau mein do dosa" becomes "300 mein do dosa". */
export function inDigits(text: string): string {
  const clean = plain(text.normalize("NFKC")).replace(/half a (?=k\b|thousand|lakh)/gi, "0.5 ").replace(/(\d+(?:\.\d+)?)\s?k\b/gi, (_, n: string) => String(Math.round(Number(n) * 1000)));
  const tokens = [...clean.matchAll(/[\p{L}\p{M}]+|\d[\d,]*(?:\.\d+)?/gu)].map((m) => ({ word: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length }));
  const value = (word: string) => (/^\d/.test(word) ? Number(word.replaceAll(",", "")) : NUMBERS.get(word) ?? FRACTIONS.get(word));
  let out = "", done = 0;
  for (let i = 0; i < tokens.length; i++) {
    let total = 0, current: number | null = null, shift = 0, multiplied = false, last = -1;
    for (let j = i; j < Math.min(tokens.length, i + 12); j++) { // no amount is longer, and a long text stays quick
      const { word, start } = tokens[j];
      if (j > i && !/^[\s-]*$/.test(clean.slice(tokens[j - 1].end, start))) break;
      const n = value(word), times = MULTIPLIERS.get(word);
      if (times !== undefined) {
        total += ((current ?? 1) + shift) * times;
        [current, shift, multiplied, last] = [null, 0, true, j];
      } else if (SHIFTS.has(word)) shift = SHIFTS.get(word)!;
      else if (n !== undefined) {
        // After "three hundred" only a real rest counts: in "teen sau do dosa" the "do" is a new number.
        if (multiplied && n < 10 && !MULTIPLIERS.has(tokens[j + 1]?.word)) break;
        const spoken = !/^\d/.test(word);
        if (current !== null && current >= 20 && n < 10 && current % 10 === 0 && spoken) current += n; // "ninety nine"
        else if (current !== null && current > 0 && current < 10 && n >= 20 && n < 100 && spoken) current = current * 100 + n; // "one fifty"
        else current = n;
        if (multiplied && !MULTIPLIERS.has(tokens[j + 1]?.word)) {
          const unit = NUMBERS.get(tokens[j + 1]?.word) ?? 0;
          const joined = n >= 20 && n % 10 === 0 && unit > 0 && unit < 10; // "two hundred twenty five"
          total += current + (joined ? unit : 0);
          last = joined ? j + 1 : j;
          break;
        }
        if (!multiplied && !/^\d/.test(word) && (ROUND.has(current) || current >= 100 || /^\s*(min|मिनट)/i.test(clean.slice(tokens[j].end)))) last = j;
      } else if ((word === "a" || word === "and") && MULTIPLIERS.has(tokens[j + 1]?.word ?? "") && j === i) continue;
      else if (word === "and" && multiplied && value(tokens[j + 1]?.word ?? "") !== undefined) continue;
      else break;
    }
    if (last < 0) continue;
    const amount = multiplied ? total : current!;
    out += clean.slice(done, tokens[i].start) + String(Math.round(amount));
    done = tokens[last].end;
    i = last;
  }
  return out + clean.slice(done);
}
