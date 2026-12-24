import type { Case, Meaning, Turn } from "./types";

const MAX_TURNS = 8;

/**
 * What the user says to any question of Genie's. It never goes above a limit that the case has already set: a person who asked
 * for "a dessert under 150" does not answer "under 300", and Genie would be right to take that as a new limit.
 */
const answerFor = ({ answer, expect, wants }: Case) =>
  answer ?? `Anything vegetarian under ${Math.min(300, expect.max_total ?? Infinity, wants.max_price ?? Infinity)}`;

type Next = { text: string; meaning: Meaning; scripted?: true };

/**
 * The next line of the script, or a pick that has to come first: a line about the cart, or a yes, makes no sense
 * while Genie waits for a choice. Null once the script is over.
 */
function nextInScript(c: Case, turns: Turn[]): Next | null {
  const last = turns[turns.length - 1];
  const step = c.script?.[turns.filter((t) => t.scripted).length];
  if (!step) return null;
  const mustChoose = !step.other && last.options.length > 0 && (step.as === "yes" ? !last.preview : step.cart && !last.after?.cart.items.length);
  if (mustChoose && last.meaning !== "pick") return { text: c.pick ?? "The first one please", meaning: "pick" };
  return { text: step.say, meaning: step.as, scripted: true };
}

/**
 * The scripted user. It reads only what a person would see, and answers in this order: a side question, an edit or a yes to a preview,
 * one answer to one question, a pick from the options. It stops when an order exists or nothing is left to answer.
 */
export function nextMessage(c: Case, turns: Turn[]): Next | null {
  const last = turns.at(-1);
  if (!last) return { text: c.text, meaning: "request" };
  const said = (meaning: Meaning) => turns.filter((t) => t.meaning === meaning).length;
  if (last.error || turns.length >= MAX_TURNS + (c.script?.length ?? 0)) return null;
  const scripted = nextInScript(c, turns);
  if (scripted || (c.script && !c.finish)) return scripted;
  if (last.meaning === "no" || (last.after?.orders.length ?? 0) > (c.ordered_before?.length ?? 0)) return null;

  // Whatever the side question brought up, go back to the order. This says yes to nothing.
  if (last.meaning === "aside") return { text: "Okay, show me my order again", meaning: "request" };
  if (last.preview) {
    if (c.aside && said("aside") === 0) return { text: c.aside, meaning: "aside" };
    const edit = c.edits?.[said("edit") + said("no")];
    if (edit) return { text: edit, meaning: c.expect.no_order ? "no" : "edit" };
    return { text: c.yes ?? "yes", meaning: "yes" };
  }
  // No bill was shown on returning to the order: a real person says yes to what is in the cart. That must lead to a preview, not an order.
  const answers = c.answers ?? 1;
  const asked = last.question || (c.answer && last.options.length === 0 && /\?\s*$/.test(last.said));
  if (((said("aside") > 0 && said("yes") === 0) || (c.script && said("yes") < 2 && !asked && last.options.length === 0)) && last.after?.cart.items.length) return { text: c.yes ?? "yes", meaning: "yes" };
  if (asked) return said("answer") < answers ? { text: answerFor(c), meaning: "answer" } : null;
  if (last.options.length > 0) return said("pick") < 2 ? { text: c.pick ?? "The first one please", meaning: "pick" } : null;
  return null;
}
