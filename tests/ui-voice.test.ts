import { beforeEach, describe, expect, it, vi } from "vitest";
import * as fc from "fast-check";
import { isPlainYes } from "../src/genie/consent";
import { createDictation, createSpeaker, holdsYes, mustCheck, recogniserIn, type DictationState, type Microphone } from "../src/components/chat/use-voice";

/** Plays the browser's part. Like the real one, `abort` and `stop` end it later, not at once. */
class StandIn {
  static made: StandIn[] = [];
  static refuse = false;
  lang = ""; interimResults = false; calls: string[] = [];
  onresult: ((event: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  constructor() { StandIn.made.push(this); }
  start() { if (StandIn.refuse) throw new DOMException("no", "InvalidStateError"); this.calls.push("start"); }
  stop() { this.calls.push("stop"); }
  abort() { this.calls.push("abort"); }
  hear(...parts: [string, "partial" | "final"][]) { this.onresult?.({ results: parts.map(([transcript, kind]) => ({ 0: { transcript }, isFinal: kind === "final" })) }); }
  fail(error: string) { this.onerror?.({ error }); this.onend?.(); }
  end() { this.onend?.(); }
}

let microphone: Microphone, states: DictationState[], log: string[];
beforeEach(() => { StandIn.made = []; StandIn.refuse = false; microphone = { open: false }; states = []; log = []; });

function dictation(recogniser: typeof StandIn | undefined = StandIn) {
  const d = createDictation({ recogniser: () => recogniser, microphone, hush: () => log.push("hush"), onState: (s) => states.push(s) });
  d.connect({ onText: (t) => log.push(`text:${t}`), onDone: (t, whole) => log.push(`${whole ? "whole" : "unsure"}:${t}`) });
  return d;
}
const rec = () => StandIn.made.at(-1)!;
const state = () => states.at(-1)!;
const done = () => log.filter((l) => /^(whole|unsure):/.test(l));

describe("which browsers can listen", () => {
  it("finds the standard name, the older webkit name, or nothing", () => {
    class Old extends StandIn {}
    expect(recogniserIn({ SpeechRecognition: StandIn, webkitSpeechRecognition: Old })).toBe(StandIn);
    expect(recogniserIn({ webkitSpeechRecognition: Old })).toBe(Old);
    expect(recogniserIn({})).toBeUndefined();
  });
  it("does nothing without one", () => {
    const d = createDictation({ recogniser: () => undefined, microphone, hush: () => {}, onState: (s) => states.push(s) });
    d.start("en-IN"); d.stop(); d.cancel();
    expect(states.some((s) => s.listening)).toBe(false);
    expect(microphone.open).toBe(false);
  });
});

describe("listening", () => {
  it.each(["en-IN", "hi-IN"] as const)("listens in %s, with partial results, and shows it", (language) => {
    dictation().start(language);
    expect(rec()).toMatchObject({ lang: language, interimResults: true, calls: ["start"] });
    expect(state()).toEqual({ listening: true, error: null });
    expect(microphone.open).toBe(true);
  });
  it("shows partial words, and hands over the whole sentence once at the end", () => {
    dictation().start("en-IN");
    rec().hear(["masala", "partial"]);
    rec().hear(["masala dosa", "final"]);
    expect(done()).toEqual([]);
    rec().end();
    expect(log.filter((l) => l !== "hush")).toEqual(["text:masala", "text:masala dosa", "whole:masala dosa"]);
    expect(state()).toEqual({ listening: false, error: null });
    expect(microphone.open).toBe(false);
  });
  it("puts one space between parts, with or without one from the browser", () => {
    dictation().start("hi-IN");
    rec().hear(["मसाला डोसा", "final"], ["दो  प्लेट", "final"], [" जल्दी", "final"]);
    rec().end();
    expect(done()).toEqual(["whole:मसाला डोसा दो प्लेट जल्दी"]);
  });
  it("does not call words whole while any part of them is still a guess", () => {
    dictation().start("en-IN");
    rec().hear(["two dosa", "final"], ["and a", "partial"]);
    rec().end();
    expect(done()).toEqual(["unsure:two dosa and a"]);
  });
  it("opens one microphone, however fast the taps come", () => {
    const d = dictation();
    d.start("en-IN"); d.start("en-IN");
    expect(StandIn.made).toHaveLength(1);
  });
  it("can listen again afterwards", () => {
    const d = dictation();
    d.start("en-IN"); rec().hear(["one", "final"]); rec().end();
    d.start("hi-IN"); rec().hear(["two", "final"]); rec().end();
    expect(done()).toEqual(["whole:one", "whole:two"]);
  });
});

describe("when it goes wrong", () => {
  it.each([
    ["not-allowed", /blocked/], ["service-not-allowed", /does not allow/], ["no-speech", /did not hear/], ["audio-capture", /No microphone/],
    ["network", /did not answer/], ["language-not-supported", /language/], ["something-new", /try again/],
  ])("explains %s and is ready again", (code, message) => {
    const d = dictation();
    d.start("en-IN");
    rec().fail(code);
    expect(state().listening).toBe(false);
    expect(state().error).toMatch(message);
    expect(done()).toEqual([]);
    expect(microphone.open).toBe(false);
    d.start("en-IN");
    expect(state()).toEqual({ listening: true, error: null });
  });
  it("hands over half a sentence as unsure after a network error, even if the browser called it final", () => {
    dictation().start("en-IN");
    rec().hear(["two paneer", "final"]);
    rec().fail("network");
    expect(done()).toEqual(["unsure:two paneer"]);
  });
  it("says so if the browser ends without a word and without an error", () => {
    dictation().start("en-IN");
    rec().end();
    expect(state().error).toMatch(/did not hear/);
  });
  it("survives a browser that refuses to start", () => {
    StandIn.refuse = true;
    const d = dictation();
    d.start("en-IN");
    expect(state()).toEqual({ listening: false, error: expect.stringMatching(/could not start/) });
    expect(microphone.open).toBe(false);
    StandIn.refuse = false;
    d.start("en-IN");
    expect(state().listening).toBe(true);
  });
});

describe("stopping and leaving", () => {
  it("stop waits for the last words", () => {
    const d = dictation();
    d.start("en-IN"); d.stop();
    expect(rec().calls).toEqual(["start", "stop"]);
    expect(state().listening).toBe(true);
    rec().hear(["one thali", "final"]); rec().end();
    expect(done()).toEqual(["whole:one thali"]);
  });
  it("is silent if the user stops without a word", () => {
    const d = dictation();
    d.start("en-IN"); d.stop(); rec().end();
    expect(state()).toEqual({ listening: false, error: null });
  });
  it("cancel closes the microphone at once, and nothing said before or after it counts", () => {
    const d = dictation();
    d.start("en-IN");
    const left = rec();
    left.hear(["one thali", "final"]);
    d.cancel();
    expect(left.calls).toEqual(["start", "abort"]);
    expect(state()).toEqual({ listening: false, error: null });
    expect(microphone.open).toBe(false);
    log = [];
    left.hear(["yes", "final"]); left.fail("aborted");
    expect(log).toEqual([]);
    expect(state().error).toBeNull();
  });
  it("a cancelled session that ends late does not close the next one", () => {
    const d = dictation();
    d.start("en-IN");
    const old = rec();
    d.cancel(); d.start("en-IN"); old.end();
    expect(state().listening).toBe(true);
    expect(microphone.open).toBe(true);
  });
});

describe("the page may change while the microphone is open", () => {
  it("the words go to the page as it is at the end, not as it was at the start", () => {
    const d = dictation();
    d.start("en-IN");
    d.connect({ onText: () => {}, onDone: (t) => log.push(`now:${t}`) }); // a bill has opened since
    rec().hear(["yes", "final"]); rec().end();
    expect(log).toContain("now:yes");
    expect(done()).toEqual([]);
  });
});

describe("what waits for a tap on Send", () => {
  it.each(["yes", "Yes.", "haan", "हाँ", "one more dosa", "no"])("everything under a bill: %s", (words) => {
    expect(mustCheck(words, { whole: true, billOpen: true })).toBe(true);
  });
  it.each(["yes", "Yes.", "ok", "haan kar do", "हाँ", "place the order"])("a yes, even if no bill is known: %s", (words) => {
    expect(mustCheck(words, { whole: true, billOpen: false })).toBe(true);
  });
  it.each(["yes order the medu vada", "Medu vada, yes!", "no wait, yes", "do idli mangwa do", "ok two dosas", "मेदु वड़ा, हाँ"])("a yes among other words: %s", (words) => {
    expect(mustCheck(words, { whole: true, billOpen: false })).toBe(true);
  });
  it("whatever the server takes as a yes, with any dish on the bill", async () => {
    const yes = ["yes", "yesss", "haan", "haaan", "sure", "go ahead", "place", "order it", "bhej do", "kar dijiye", "ok", "theek hai", "हाँ", "मंगवा दो"];
    const other = ["order", "the", "please", "medu", "vada", "for me", "bhai", "now", "masala", "it", "ek", "not", "and"];
    let accepted = 0;
    await fc.assert(fc.property(fc.array(fc.constantFrom(...yes, ...other, "medu", "vada"), { minLength: 1, maxLength: 6 }), fc.constantFrom(" ", ", "), fc.constantFrom("", ".", "!"), (parts, gap, end) => {
      const words = parts.join(gap) + end;
      if (!isPlainYes(words, "Medu Vada") && !isPlainYes(words)) return;
      accepted++;
      expect(holdsYes(words), words).toBe(true);
    }), { numRuns: 20_000 });
    expect(accepted).toBeGreaterThan(500);
  });
  it("words that were cut off", () => expect(mustCheck("two paneer", { whole: false, billOpen: false })).toBe(true));
  it.each(["masala dosa", "मसाला डोसा", "chicken biryani under 300"])("but not a finished request: %s", (words) => {
    expect(mustCheck(words, { whole: true, billOpen: false })).toBe(false);
  });
});

describe("asking for a bill while the microphone is open", () => {
  it("closes it, and what was said is not sent", () => {
    dictation().start("en-IN");
    rec().hear(["yes order the medu vada", "final"]);
    microphone.close?.();
    expect(microphone.open).toBe(false);
    rec().end();
    expect(done()).toEqual([]);
  });
});

describe("Genie's spoken reply", () => {
  const synth = { speak: vi.fn(), cancel: vi.fn() };
  const speaker = () => createSpeaker({ synth, utterance: (text) => ({ text, lang: "" }), microphone });
  beforeEach(() => { synth.speak.mockClear(); synth.cancel.mockClear(); });

  it("is not spoken while the microphone is open, and is spoken after", () => {
    const d = dictation(), s = speaker();
    d.start("en-IN");
    s.say("Shall I place this order? Say yes.", "en-IN");
    expect(synth.speak).not.toHaveBeenCalled();
    rec().hear(["dosa", "final"]); rec().end();
    s.say("Here is your bill.", "en-IN");
    expect(synth.speak).toHaveBeenCalledTimes(1);
  });
  it("is silenced before the microphone opens", () => {
    const seen: boolean[] = [];
    createDictation({ recogniser: () => StandIn, microphone, hush: () => seen.push(StandIn.made.length === 0), onState: () => {} }).start("en-IN");
    expect(seen).toEqual([true]);
  });
  it("replaces the one before, and uses a Hindi voice for Hindi text", () => {
    speaker().say("ठीक है", "en-IN");
    speaker().say("Okay", "en-IN");
    speaker().say("Theek hai", "hi-IN");
    expect(synth.speak.mock.calls.map(([u]) => u.lang)).toEqual(["hi-IN", "en-IN", "hi-IN"]);
    expect(synth.cancel).toHaveBeenCalledTimes(3);
  });
  it("does nothing in a browser without speech", () => {
    const s = createSpeaker({ synth: undefined, utterance: (text) => ({ text, lang: "" }), microphone });
    expect(() => { s.say("Hi", "en-IN"); s.hush(); }).not.toThrow();
  });
});
