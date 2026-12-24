import { words } from "./query-words";

/** Spellings that sound alike become equal: paneer/panir, jamoon/jamun, idly/idli, wada/vada, daal/dal. */
export const fold = (word: string) => word
  .replace(/oo/g, "u").replace(/[ey]/g, "i").replace(/w/g, "v").replace(/(.)\1+/g, "$1");

/** Edit distance in which swapping two neighbouring letters counts as one edit. */
export function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** Whether one folded word can be a typing error of the other. Strict for short words: "chai" is not "chaat", "kadhi" not "kathi", "day" not "dahi". */
export function closeEnough(a: string, b: string): boolean {
  if (a === b) return true;
  const length = Math.max(a.length, b.length);
  if (a[0] !== b[0] || length < 5) return false; // "mustard" is not "custard"
  if (length === 5 && a.length === b.length && [...a].sort().join() !== [...b].sort().join()) return false; // "diary" is dairy, "paper" is not paneer
  return distance(a, b) <= (length < 9 ? 1 : 2);
}

/** Finds the menu words that a typed word stands for, or null. "panipuri" stands for two. */
export function createSpeller(dishNames: Iterable<string>) {
  const known = new Set<string>();
  const byFold = new Map<string, string[]>();
  for (const name of new Set(dishNames)) {
    const list = words(name);
    list.forEach((word, i) => {
      known.add(word);
      byFold.set(fold(word), [word]);
      if (i > 0) byFold.set(fold(list[i - 1] + word), [list[i - 1], word]);
    });
  }
  return (word: string): string[] | null => {
    if (known.has(word)) return [word];
    const whole = word.length > 3 ? [...known].find((menu) => menu.length === word.length + 1 && menu.startsWith(word)) : undefined;
    if (whole) return [whole]; // "panee" sounds like "pani", but it is "paneer" cut short
    const typed = fold(word);
    let best: { menu: string[]; edits: number } | null = null;
    for (const [candidate, menu] of byFold) {
      if (!closeEnough(typed, candidate)) continue;
      const edits = distance(typed, candidate);
      if (edits < (best?.edits ?? Infinity)) best = { menu, edits };
    }
    return best?.menu ?? null;
  };
}
