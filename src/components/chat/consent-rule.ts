/*
 * When a press is an agreement. One rule for bills, chips, Send, a typed or spoken yes, and every other button that
 * agrees to something:
 *
 *   ONE fresh press must begin and end while the question is awake. A question is awake after it was really visible, in
 *   one place, for its whole wait, with nobody pressing anything. Whatever covers or moves it puts it back to sleep.
 *
 * No React and no browser here, so that it can be tested. deliberate.ts connects it to the page.
 */

/** Where the parts of a question are on the screen, as numbers. Null: a part is covered, cut off or not drawn. */
export type Sight = readonly number[] | null;
export type State = "hidden" | "looking" | "awake";
export type Question = {
  waitMs: number;
  look: () => Sight;
  /** A typed yes answers it too. */
  byWords?: boolean;
  onState?: (state: State) => void;
};

const MOVED_PX = 8;
/** A frozen page draws nothing, so a long gap between two looks counts only this much. */
const LONGEST_LOOK_MS = 250;
/** After this long without a look, nobody knows what was on the screen. */
const UNSEEN_MS = 1000;

type Rule = { question: Question; /** Null until the first look. */ state: State | null; place: Sight; lookedMs: number };
type Press = { id: string; on: unknown; pointer: boolean; saw: Set<Question> };

export function createConsent() {
  const rules = new Map<Question, Rule>();
  const held = new Set<string>();
  let press: Press | null = null; // under way, or over and waiting for its click
  let act: Press | null = null; // the press that the page is handling right now

  function become(rule: Rule, state: State) {
    if (state !== "awake") rule.lookedMs = 0;
    if (rule.state === state) return;
    rule.state = state;
    rule.question.onState?.(state);
  }
  /** Only ever puts to sleep. */
  function look(rule: Rule) {
    const place = rule.question.look(), before = rule.place;
    const same = place !== null && before !== null && place.length === before.length && place.every((n, i) => Math.abs(n - before[i]) <= MOVED_PX);
    if (same) return;
    rule.place = place;
    become(rule, place ? "looking" : "hidden");
  }
  /** Any press, anywhere, starts the wait of a sleeping question again. */
  function disturb() {
    for (const rule of rules.values()) {
      look(rule);
      if (rule.state !== "awake") rule.lookedMs = 0;
    }
  }
  /** Every question sleeps for its full wait, whatever it looks like now. */
  function interrupted() {
    for (const rule of rules.values()) {
      rule.place = null;
      become(rule, "looking");
    }
  }
  const unseen = (ms: number) => { if (ms > UNSEEN_MS) interrupted(); };
  const awake = () => new Set([...rules.values()].filter((r) => r.state === "awake").map((r) => r.question));

  function agrees(question: Question): boolean {
    const rule = rules.get(question);
    if (!act || !rule || !act.saw.has(question)) return false;
    look(rule);
    return rule.state === "awake";
  }

  return {
    /** Returns how to take it away again. */
    ask(question: Question) {
      rules.set(question, { question, state: null, place: null, lookedMs: 0 });
      return () => { rules.delete(question); };
    },
    /** Something came over the page or left it. It may be gone before the next look, so the page has to say it. */
    interrupted,
    /** Before a press: how long ago the page was last drawn. */
    unseen,
    /** The page has been drawn again, this long after the last time. The only way to wake up. */
    drawn(ms: number) {
      unseen(ms);
      for (const rule of rules.values()) {
        look(rule);
        if (rule.state !== "looking" || held.size > 0) continue;
        rule.lookedMs += Math.min(ms, LONGEST_LOOK_MS);
        if (rule.lookedMs >= rule.question.waitMs) become(rule, "awake");
      }
    },
    /** A pointer or a key goes down on something. `again`: the key is only being held. */
    down(id: string, on: unknown, { pointer = false, again = false } = {}) {
      disturb();
      held.add(id);
      press = again ? null : { id, on, pointer, saw: awake() };
      act = pointer ? null : press; // a key acts as it goes down, a pointer with its click
    },
    up(id: string) {
      held.delete(id);
      disturb();
    },
    /** The pointer became a scroll, or the window lost it. It will not click. */
    lost(id?: string) {
      if (id === undefined) held.clear(); else held.delete(id);
      press = act = null;
      disturb();
    },
    /** `pointer`: made by a mouse, pen or finger. Otherwise by a key, or by a screen reader, which presses nothing first. */
    click(on: unknown, pointer: boolean) {
      const mine = press;
      press = act = null;
      if (mine && mine.pointer === pointer && mine.on === on) act = mine;
      // A pointer always goes down before it clicks. A click without that press (it was lost, for example when the window
      // lost the focus while the button was held) may have begun while the question slept, so it agrees to nothing.
      else if (held.size === 0 && !pointer) {
        disturb();
        act = { id: "click", on, pointer, saw: awake() };
      }
    },
    /** The page has handled the press. */
    handled() { act = null; },
    agrees,
    /** For words: a yes needs an open question, and all that are open must have been seen. */
    agreesInWords() {
      const open = [...rules.keys()].filter((q) => q.byWords);
      return open.length > 0 && open.every(agrees);
    },
    /** What stands between the user and an answer in words. Null: no question can be answered any more. */
    openState(): State | null {
      const states = [...rules.values()].filter((r) => r.question.byWords).map((r) => r.state);
      return states.length === 0 ? null : states.includes("hidden") ? "hidden" : states.every((s) => s === "awake") ? "awake" : "looking";
    },
  };
}
