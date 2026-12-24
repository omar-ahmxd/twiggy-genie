import { useCallback, useEffect, useRef, useState } from "react";
import { createConsent, type Question, type Sight, type State } from "./consent-rule";

/* Connects the rule in consent-rule.ts to the page: what is drawn, what is pressed, and which buttons ask. */

/** One for the whole page, because a press anywhere matters to every question. */
export const consent = createConsent();

const KEYS = new Set(["Enter", " "]);
const LOOK_EVERY_MS = 80;
const pressedOn = (event: Event) => {
  const target = event.target instanceof Element ? event.target : null;
  return target?.closest("button, a, textarea, input, select") ?? target;
};

const isSheet = (change: MutationRecord) => change.target instanceof HTMLDialogElement;

/** Must run as long as the chat is on the page, so that a key that is already down when a bill appears is known. */
export function watchPresses() {
  const life = new AbortController(), options = { capture: true, signal: life.signal };
  const on = <K extends keyof WindowEventMap>(name: K, listener: (event: WindowEventMap[K]) => void) => window.addEventListener(name, listener, options);
  const handledSoon = () => setTimeout(consent.handled, 0); // after every listener of this event
  let pointers = new Set<string>();
  const pointer = (e: PointerEvent) => `pointer ${e.pointerId}`;

  let last = performance.now(), timer = 0, frame = 0;
  // The page looks only every LOOK_EVERY_MS, and a slow one less often. A sheet can come and go in between.
  const sheets = new MutationObserver((changes) => { if (changes.some(isSheet)) consent.interrupted(); });
  sheets.observe(document, { subtree: true, attributes: true, attributeFilter: ["open"] });
  /** Before every press: what happened since the last look? */
  const catchUp = () => {
    if (sheets.takeRecords().some(isSheet)) consent.interrupted();
    consent.unseen(performance.now() - last);
  };

  on("pointerdown", (e) => {
    catchUp();
    // A first pointer means that no other can still be down. A release can get lost, for example in a context menu.
    if (e.isPrimary) { pointers.forEach((id) => consent.lost(id)); pointers = new Set(); }
    if (e.button !== 0) return consent.lost(pointer(e));
    pointers.add(pointer(e));
    consent.down(pointer(e), pressedOn(e), { pointer: true });
  });
  on("pointerup", (e) => { catchUp(); consent.up(pointer(e)); });
  on("pointercancel", (e) => consent.lost(pointer(e)));
  on("keydown", (e) => {
    if (!KEYS.has(e.key)) return;
    catchUp();
    consent.down(e.key, pressedOn(e), { again: e.repeat });
    handledSoon();
  });
  on("keyup", (e) => { if (KEYS.has(e.key)) consent.up(e.key); });
  // `detail` counts the clicks of a pointer. It is 0 for keys and for most screen readers.
  on("click", (e) => { catchUp(); consent.click(pressedOn(e), e.detail > 0); handledSoon(); });
  // Every element that loses the focus also sends a blur through here. Only the window's own means that a release was missed.
  on("blur", (e) => { if (e.target === window) consent.lost(); });

  // A frame is only asked for when the page is really drawn, so a hidden or frozen page never wakes anything.
  const next = () => { timer = window.setTimeout(() => { frame = requestAnimationFrame(look); }, LOOK_EVERY_MS); };
  function look() {
    const now = performance.now();
    consent.drawn(now - last);
    last = now;
    next();
  }
  next();
  return () => { sheets.disconnect(); life.abort(); clearTimeout(timer); cancelAnimationFrame(frame); consent.lost(); };
}

/** The part of the page that is on the screen. An open keyboard makes it smaller; zooming in with two fingers does not count. */
function onScreen(x: number, y: number) {
  const seen = window.visualViewport;
  if (!seen || seen.scale > 1.01) return true;
  return x >= seen.offsetLeft && y >= seen.offsetTop && x <= seen.offsetLeft + seen.width && y <= seen.offsetTop + seen.height;
}

/** Where the elements are, if the user can see them: the browser is asked what lies on top at each edge. */
function sightOf(elements: Element[], whole: boolean): Sight {
  if (document.visibilityState !== "visible" || elements.length === 0) return null;
  const place: number[] = [];
  for (const element of elements) {
    const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
    const x = left + width / 2, y = top + height / 2;
    const points = whole ? [[x, top + 3], [x, bottom - 3], [left + 3, y], [right - 3, y]] : [[x, y]];
    if (width === 0 || !points.every(([px, py]) => onScreen(px, py) && element.contains(document.elementFromPoint(px, py)))) return null;
    place.push(left, top, right, bottom);
  }
  return place;
}

type Options = {
  /** What must be in view, whole and at the same time. Without it, the middle of the area is enough. */
  parts?: (area: HTMLElement) => (Element | null)[];
  /** A yes in words answers this too. */
  byWords?: boolean;
};

/**
 * For the buttons in an area that agree to something. Spread `guard` on the area: it swallows every click that is no
 * agreement, also one from a key or a screen reader. Asleep until an effect has run and the user could look.
 */
export function useDeliberate<A extends HTMLElement>(waitMs: number, { parts, byWords }: Options = {}) {
  const area = useRef<A>(null);
  const mine = useRef<Question | null>(null);
  const partsNow = useRef(parts);
  const [state, setState] = useState<State>("looking");
  useEffect(() => { partsNow.current = parts; });

  useEffect(() => {
    const wanted = () => (area.current ? (partsNow.current?.(area.current) ?? [area.current]) : []).filter((e) => e !== null);
    const question: Question = { waitMs, byWords, onState: setState, look: () => sightOf(wanted(), partsNow.current !== undefined) };
    mine.current = question;
    const leave = consent.ask(question);
    return () => { leave(); mine.current = null; };
  }, [waitMs, byWords]);

  const onClickCapture = useCallback((event: { preventDefault(): void; stopPropagation(): void }) => {
    if (mine.current && consent.agrees(mine.current)) return;
    event.preventDefault();
    event.stopPropagation();
    // Whoever presses a button that is partly out of view gets to see all of it. Then it can wake up.
    if (area.current) for (const part of partsNow.current?.(area.current) ?? []) part?.scrollIntoView({ block: "nearest" });
  }, []);
  return { ready: state === "awake", state, guard: { ref: area, onClickCapture } };
}
