import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { agreesToCancel, agreesToEmpty, agreesToLeaveOut, agreesToRaise, agreesToRemove, isPlainNo, isPlainYes } from "@/genie/consent";

export const VOICE_LANGUAGES = { "en-IN": "English", "hi-IN": "हिन्दी" };
export type VoiceLanguage = keyof typeof VOICE_LANGUAGES;

/* The Web Speech API is not in TypeScript's DOM types. This is the part used here. */
type SpeechResults = ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
type Recogniser = {
  lang: string; interimResults: boolean;
  start(): void; stop(): void; abort(): void;
  onresult: ((event: { results: SpeechResults }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
};
type RecogniserClass = new () => Recogniser;

export function recogniserIn(browser: object) {
  const w = browser as { SpeechRecognition?: RecogniserClass; webkitSpeechRecognition?: RecogniserClass };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

const NOTHING_HEARD = "I did not hear anything. Tap the microphone and try again.";
const ERRORS: Record<string, string> = {
  "not-allowed": "The microphone is blocked. Allow it in your browser settings.",
  "service-not-allowed": "This browser does not allow speech input here.",
  "language-not-supported": "This browser cannot listen in that language. Choose another one, or type.",
  "no-speech": NOTHING_HEARD,
  "audio-capture": "No microphone was found.",
  network: "The browser's speech service did not answer. Check your internet connection, or type.",
};

/** One for the whole page. Genie does not speak while it is open, or it would hear itself. */
export type Microphone = { open: boolean; close?: () => void };
const pageMicrophone: Microphone = { open: false };
/** For everything that starts work without speech, above all a request for a bill. What was said stays in the box, unsent. */
export const closeMicrophone = () => pageMicrophone.close?.();

export type DictationState = { listening: boolean; error: string | null };
const IDLE: DictationState = { listening: false, error: null };
type Listener = {
  /** The words so far. */
  onText: (text: string) => void;
  /** All words, once. `whole` is false if they were cut off or are still a guess. */
  onDone: (text: string, whole: boolean) => void;
};

/** Speech to text, without React or a real browser, so that it can be tested. */
export function createDictation({ recogniser, microphone, hush, onState }: {
  recogniser: () => RecogniserClass | undefined;
  microphone: Microphone;
  hush: () => void;
  onState: (state: DictationState) => void;
}) {
  let listener: Listener = { onText: () => {}, onDone: () => {} };
  let current: Recogniser | null = null;
  let stopped = false;

  function close(error: string | null) {
    current = null;
    microphone.open = false;
    onState({ listening: false, error });
  }

  /** The user has gone on to something else. Nothing that was said is sent. */
  function cancel() {
    const left = current;
    if (!left) return;
    close(null);
    left.abort();
  }

  return {
    cancel,
    /** The page can change while the user speaks, for example a bill opens. The newest listener counts. */
    connect(next: Listener) { listener = next; },
    start(language: VoiceLanguage) {
      const Recogniser = recogniser();
      if (!Recogniser || current) return;
      hush();
      const mine = new Recogniser();
      let text = "", whole = false, error: string | null = null;
      mine.lang = language;
      mine.interimResults = true;
      mine.onresult = ({ results }) => {
        if (current !== mine) return;
        const parts = Array.from(results);
        text = parts.map((r) => r[0].transcript).join(" ").replace(/\s+/g, " ").trim();
        whole = parts.every((r) => r.isFinal);
        listener.onText(text);
      };
      mine.onerror = (event) => { error = ERRORS[event.error] ?? "Speech input stopped. Please try again."; };
      mine.onend = () => {
        if (current !== mine) return; // cancelled
        close(error ?? (text || stopped ? null : NOTHING_HEARD));
        if (text) listener.onDone(text, whole && error === null);
      };
      current = mine;
      stopped = false;
      microphone.open = true;
      microphone.close = cancel;
      try {
        mine.start();
        onState({ listening: true, error: null });
      } catch {
        close("Speech input could not start. Please try again.");
      }
    },
    /** The user has finished. The last words still come. */
    stop() { stopped = true; current?.stop(); },
  };
}

/**
 * True if any part of the words is a yes. The server also takes a yes with the name of the dish in it, and that name is
 * not known here. Every yes that it takes has one of its known phrases in it, so looking for those is enough.
 */
export function holdsYes(text: string): boolean {
  const words = text.normalize("NFC").split(/[^\p{L}\p{M}\p{N}'’👍]+/u).filter(Boolean);
  return words.some((_, from) => words.slice(from, from + LONGEST_YES).some((_, more) => isPlainYes(words.slice(from, from + more + 1).join(" "))));
}
const LONGEST_YES = 5; // words

/**
 * An answer to a question about a rule, the cart or an order, such as "raise it" or "cancel it". A no counts too: to
 * "Should I leave out peanuts?" it is the answer that can do harm.
 */
export const answersChange = (text: string) =>
  holdsYes(text) || [agreesToRaise, agreesToRemove, agreesToEmpty, agreesToCancel, agreesToLeaveOut, isPlainNo].some((agrees) => agrees(text));

/**
 * Whether spoken words wait in the box for a tap on Send. A misheard "yes" must never order food, so everything waits
 * while a bill is open or on its way, and words with a yes in them wait always.
 */
export const mustCheck = (words: string, { whole, billOpen }: { whole: boolean; billOpen: boolean }) =>
  billOpen || !whole || holdsYes(words);

export function useDictation(language: VoiceLanguage, onText: Listener["onText"], onDone: Listener["onDone"]) {
  const [state, setState] = useState(IDLE);
  const [dictation] = useState(() => createDictation({
    recogniser: () => recogniserIn(window), microphone: pageMicrophone, hush: () => window.speechSynthesis?.cancel(), onState: setState,
  }));
  useLayoutEffect(() => dictation.connect({ onText, onDone }));
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === "hidden") dictation.cancel(); };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", dictation.cancel);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", dictation.cancel);
      dictation.cancel();
    };
  }, [dictation]);

  return { ...state, supported: recogniserIn(window) !== undefined, start: () => dictation.start(language), stop: dictation.stop, cancel: dictation.cancel };
}

/** Text to speech, without React or a real browser. */
export function createSpeaker<U extends { lang: string }>({ synth, utterance, microphone }: {
  synth: { speak(utterance: U): void; cancel(): void } | undefined;
  utterance: (text: string) => U;
  microphone: Microphone;
}) {
  return {
    say(text: string, language: VoiceLanguage) {
      if (!synth || microphone.open) return;
      const spoken = utterance(text);
      spoken.lang = /[\u0900-\u097F]/.test(text) ? "hi-IN" : language;
      synth.cancel();
      synth.speak(spoken);
    },
    hush() { synth?.cancel(); },
  };
}

/** Optional spoken replies. */
export function useSpeech(language: VoiceLanguage) {
  const [on, setOn] = useState(false);
  const [speaker] = useState(() => createSpeaker({ synth: window.speechSynthesis, utterance: (text) => new SpeechSynthesisUtterance(text), microphone: pageMicrophone }));
  const say = useCallback((text: string) => speaker.say(text, language), [speaker, language]);
  const { hush } = speaker;
  useEffect(() => hush, [hush]);

  return {
    supported: "speechSynthesis" in window, on, say, hush,
    toggle() {
      setOn(!on);
      // Speaking on the tap itself also unlocks sound on phones.
      if (on) hush(); else say("I will read my replies aloud.");
    },
  };
}
