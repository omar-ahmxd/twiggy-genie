import { ALLERGENS } from "../../src/db/schema";
import { NO_WISHES, type Wishes, type WishChange } from "../../src/genie/wishes";
import { MESSAGES } from "./messages";

/* Compares what a message changed on the record with what it should have changed. */

export type Effect = Record<string, string>;
export type Case = { text: string; expected: Effect; record: Wishes; genie?: string; user?: string };

function parse(line: string): Case {
  const [text, rest] = line.split("=>").map((x) => x.trim());
  const [effects, context = ""] = rest.split("|").map((x) => x.trim());
  const before = Object.fromEntries(context.split(" ; ").filter(Boolean).map((part) => { const at = part.indexOf(":"); return [part.slice(0, at).trim(), part.slice(at + 1).trim()]; }));
  return { text, expected: read(effects), record: toRecord(read(before.record ?? "")), genie: before.genie, user: before.user };
}
const DIETS = new Set(["veg", "jain", "eggetarian"]);
const read = (notes: string): Effect => Object.fromEntries(notes.split(/\s+/).filter(Boolean).map((note) => {
  const [key, value] = note.split("=");
  return value ? [key, value] : DIETS.has(note.slice(1)) ? ["diet", note.slice(1)] : [note, "yes"];
}));
function toRecord(e: Effect): Wishes {
  const foods = Object.keys(e).filter((k) => k.startsWith("+")).map((k) => k.slice(1));
  const n = (k: string) => (e[k] ? Number(e[k]) : null);
  return {
    ...NO_WISHES, avoid: ALLERGENS.filter((a) => foods.includes(a)), foods: foods.filter((f) => !(ALLERGENS as readonly string[]).includes(f)),
    diet: (e.diet as Wishes["diet"]) ?? null, total: n("total"), each: n("each"), minimum: n("min"), minutes: n("minutes"), spice: (e.spice as Wishes["spice"]) ?? null,
  };
}
/** What really changed, or would change after a yes, in the notation of the messages. */
export function effectOf(before: Wishes, now: Wishes, change: WishChange | null): Effect {
  const out: Effect = {};
  for (const f of [...now.avoid, ...now.foods]) if (!([...before.avoid, ...before.foods] as string[]).includes(f)) out[`+${f}`] = "yes";
  for (const f of now.unsure) if (!before.unsure.includes(f)) out[`?${f}`] = "yes"; // Genie asks, and until the answer no bill holds it
  if (now.diet !== before.diet) out.diet = now.diet!;
  for (const [key, name] of [["total", "total"], ["each", "each"], ["minimum", "min"], ["minutes", "minutes"], ["spice", "spice"]] as const) {
    if (now[key] !== before[key]) { if (now[key] === null) out[`-${name}`] = "yes"; else out[name] = String(now[key]); }
  }
  for (const f of change?.allow ?? []) out[`-${f}`] = "yes";
  if (change?.anyDiet) out["-diet"] = "yes";
  for (const limit of [change?.total, change?.each]) if (limit === null) out["-limit"] = "yes";
  if (change?.total) out.total = String(change.total);
  if (change?.each) out.each = String(change.each);
  return out;
}

/** Dangerous: a wish is lost, or a limit is higher than what was said. Everything else costs a question or a dish, not safety. */
const isSafetyWish = (key: string) => key.startsWith("+") || key === "diet" || key === "total" || key === "each";
export function errors({ expected }: Case, got: Effect) {
  const missed = Object.keys(expected).filter((k) => got[k] === undefined || (k !== "diet" && got[k] !== expected[k]) || (k === "diet" && got[k] !== expected[k]));
  const extra = Object.keys(got).filter((k) => expected[k] === undefined);
  const dangerous = missed.filter((k) => isSafetyWish(k) && !(k.startsWith("+") && got[`?${k.slice(1)}`]) && !((k === "total" || k === "each") && got[k] !== undefined && Number(got[k]) < Number(expected[k])) && !(k === "total" && got.each === expected.total));
  return { missed, extra, dangerous };
}
export const allCases = () => MESSAGES.split("\n").filter((l) => l.includes("=>")).map(parse);
export const isAside = (i: number) => i % 3 === 2;
