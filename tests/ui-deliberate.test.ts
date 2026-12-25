import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { createConsent, type Question, type Sight } from "../src/components/chat/consent-rule";

/* When a press is an agreement. The page draws every 100 ms here. */
const HERE: Sight = [10, 500, 200, 540];
function page(waitMs = 1000, byWords = true) {
  const consent = createConsent();
  const see = { place: HERE as Sight };
  const onState = vi.fn();
  const bill: Question = { waitMs, byWords, onState, look: () => see.place };
  const leave = consent.ask(bill);
  /** A sheet over the page. The rule looks only now and then, so the page tells it, see deliberate.ts. */
  const cover = () => { see.place = null; consent.interrupted(); };
  const uncover = (place = HERE) => { see.place = place; consent.interrupted(); };
  const wait = (ms: number) => { for (let t = 0; t < ms; t += 100) consent.drawn(100); };
  /** Presses and lets go; says if that was an agreement. */
  const tap = (on = "yes", from = on) => {
    consent.down("p", from, { pointer: true });
    consent.up("p");
    consent.click(on, true);
    const yes = consent.agrees(bill);
    consent.handled();
    return yes;
  };
  /** Enter in the message box, or on a button, which then clicks. */
  const key = (on = "box", again = false) => {
    consent.down("Enter", on, { again });
    if (on !== "box") consent.click(on, false);
    const yes = consent.agrees(bill);
    consent.handled();
    return yes;
  };
  return { consent, bill, see, onState, leave, cover, uncover, wait, tap, key };
}
const awakePage = (waitMs?: number) => { const p = page(waitMs); p.wait(2000); return p; };

describe("a question is asleep", () => {
  it("before anything was drawn", () => { const p = page(); expect(p.tap()).toBe(false); expect(p.key()).toBe(false); expect(p.consent.openState()).not.toBe("awake"); });
  it("until its whole wait has passed", () => {
    const p = page(1500);
    p.wait(1400); expect(p.consent.openState()).toBe("looking");
    p.wait(100); expect(p.consent.openState()).toBe("awake");
    expect(p.tap()).toBe(true);
  });
  it("while a frozen page draws nothing", () => { const p = page(); p.consent.drawn(60_000); expect(p.tap()).toBe(false); });
  it.each([100, 300, 700, 900])("under somebody who keeps pressing every %i ms", (gap) => {
    const p = page();
    for (let i = 0; i < 30; i++) { p.wait(gap); expect(p.tap()).toBe(false); expect(p.key()).toBe(false); p.consent.up("Enter"); }
    p.wait(1000);
    expect(p.tap()).toBe(true);
  });
  it("while a sheet covers it, and for a whole wait after that", () => {
    const p = awakePage();
    p.see.place = null;
    expect(p.tap("close")).toBe(false); // this tap closes the sheet
    p.see.place = HERE;
    p.wait(300); expect(p.tap()).toBe(false); // the second one of a double tap
    p.wait(900); expect(p.consent.openState()).toBe("looking");
    p.wait(100); expect(p.tap()).toBe(true);
  });
  it("after a sheet that came and went between two looks (found by the property below)", () => {
    const p = page();
    for (let i = 0; i < 4; i++) p.consent.drawn(250);
    expect(p.consent.openState()).toBe("awake");
    p.cover(); p.uncover();
    expect(p.tap()).toBe(false);
    p.wait(900); expect(p.consent.openState()).toBe("looking");
    p.wait(100); expect(p.tap()).toBe(true);
  });
  it("after the page stood still, because nobody knows what happened meanwhile", () => {
    const drawn = awakePage(); drawn.consent.drawn(1500); expect(drawn.tap()).toBe(false);
    const pressed = awakePage(); pressed.consent.unseen(1500); expect(pressed.tap()).toBe(false);
    const quick = awakePage(); quick.consent.unseen(300); quick.consent.drawn(300); expect(quick.tap()).toBe(true);
  });
  it("after it moved, but not after a shift of a few pixels", () => {
    const p = awakePage();
    p.see.place = [10, 505, 200, 545]; expect(p.tap()).toBe(true);
    p.see.place = [10, 520, 200, 560]; expect(p.tap()).toBe(false);
    p.wait(1000); expect(p.tap()).toBe(true);
  });
  it("if it drifts slowly", () => {
    const p = awakePage();
    for (let i = 1; i <= 9; i++) { p.see.place = [10, 500 + i, 200, 540 + i]; p.consent.drawn(100); }
    expect(p.tap()).toBe(false);
  });
});

describe("one fresh press", () => {
  it("counts once", () => {
    const p = awakePage();
    expect(p.tap()).toBe(true);
    expect(p.consent.agrees(p.bill)).toBe(false); // nothing is being pressed now, for example when speech ends
  });
  it("does not count if it began before the question woke up", () => {
    const p = page();
    p.wait(900);
    p.consent.down("p", "yes", { pointer: true });
    p.wait(5000);
    expect(p.consent.openState()).toBe("looking");
    p.consent.up("p"); p.consent.click("yes", true);
    expect(p.consent.agrees(p.bill)).toBe(false);
  });
  it("does not count if the question fell asleep under it", () => {
    const p = awakePage();
    p.consent.down("p", "yes", { pointer: true });
    p.see.place = null; p.consent.drawn(100); p.see.place = HERE; p.consent.drawn(100);
    p.consent.up("p"); p.consent.click("yes", true);
    expect(p.consent.agrees(p.bill)).toBe(false);
  });
  it("must begin and end on the same button", () => {
    const p = awakePage();
    expect(p.tap("yes", "close")).toBe(false);
    expect(p.tap("yes")).toBe(true);
  });
  it("is not one that became a scroll", () => {
    const p = awakePage();
    p.consent.down("p", "yes", { pointer: true }); p.consent.lost("p");
    p.see.place = [10, 300, 200, 340];
    expect(p.consent.agrees(p.bill)).toBe(false);
  });
  it("is not a key that is only being held, in the box or on a button", () => {
    const p = page();
    expect(p.key()).toBe(false);
    for (let i = 0; i < 100; i++) { p.wait(100); expect(p.key("box", true)).toBe(false); expect(p.key("yes", true)).toBe(false); }
    p.consent.up("Enter"); p.wait(1000);
    expect(p.key("box", true)).toBe(false); // even if nobody saw it go down
    p.consent.up("Enter");
    expect(p.key()).toBe(true);
  });
  it("may be a long press, a key or a click without any press, as screen readers make", () => {
    const p = awakePage();
    p.consent.down("p", "yes", { pointer: true }); p.wait(3000); p.consent.up("p"); p.consent.click("yes", true);
    expect(p.consent.agrees(p.bill)).toBe(true);
    p.consent.handled();
    expect(p.key("yes")).toBe(true); p.consent.up("Enter");
    p.consent.click("yes", false);
    expect(p.consent.agrees(p.bill)).toBe(true);
    const asleep = page(); asleep.wait(500); asleep.consent.click("yes", false);
    expect(asleep.consent.agrees(asleep.bill)).toBe(false);
  });
  it("is not the click of a press that began asleep and got lost with the window", () => {
    // Found by a browser tester: the window lost the focus during the press, the bill woke, and the release clicked.
    const p = page();
    p.consent.down("p", "yes", { pointer: true }); p.wait(200); p.consent.lost(); p.wait(1800);
    expect(p.consent.openState()).toBe("awake");
    p.consent.up("p"); p.consent.click("yes", true);
    expect(p.consent.agrees(p.bill)).toBe(false);
    p.consent.handled();
    expect(p.tap()).toBe(true);
  });
  it("works again after a release that got lost with the window", () => {
    const p = page();
    p.consent.down("p", "yes", { pointer: true }); p.wait(3000); p.consent.lost(); p.wait(1000);
    expect(p.tap()).toBe(true);
  });
});

describe("a yes in words", () => {
  it("needs an open question, and every open one awake", () => {
    const { consent } = page(1000, false); // a button that words do not answer
    for (let i = 0; i < 20; i++) consent.drawn(100);
    consent.down("Enter", "box");
    expect(consent.agreesInWords()).toBe(false);
    expect(consent.openState()).toBeNull();
    const p = awakePage();
    p.consent.down("Enter", "box"); expect(p.consent.agreesInWords()).toBe(true); p.consent.up("Enter");
    const leave = p.consent.ask({ waitMs: 1000, byWords: true, look: () => HERE });
    p.consent.down("Enter", "box"); expect(p.consent.agreesInWords()).toBe(false); p.consent.up("Enter");
    leave(); p.leave();
    p.consent.down("Enter", "box"); expect(p.consent.agreesInWords()).toBe(false);
  });
  it("is told what is missing", () => {
    const p = awakePage(); p.see.place = null; p.consent.drawn(100);
    expect(p.consent.openState()).toBe("hidden");
    expect(p.onState.mock.calls.map(([s]) => s)).toEqual(["looking", "awake", "hidden"]);
  });
});

it("in any order of events, an agreement follows a full quiet wait in one visible place", async () => {
  const event = fc.oneof(
    { weight: 6, arbitrary: fc.record({ do: fc.constant("draw" as const), ms: fc.integer({ min: 1, max: 1400 }) }) },
    { weight: 5, arbitrary: fc.record({ do: fc.constantFrom("down" as const, "lost" as const, "cover" as const, "move" as const, "tap" as const, "key" as const, "held" as const, "bare" as const) }) },
    { weight: 5, arbitrary: fc.record({ do: fc.constantFrom("rest" as const, "show" as const, "up" as const) }) }, // or hardly any press would count
  );
  let agreed = 0;
  await fc.assert(fc.property(fc.array(event, { minLength: 5, maxLength: 60 }), (events) => {
    const p = page(1000);
    // The same rule, kept in the simplest way: how long was it quiet, visible and still before this press?
    let quiet = 0, down = false, y = 500, wasAwake = false;
    const ripe = () => quiet >= 1000 || wasAwake;
    for (const e of events) {
      if (e.do === "draw") { p.consent.drawn(e.ms); if (e.ms > 1000) { quiet = 0; wasAwake = false; } if (p.see.place && !down) quiet += e.ms; }
      if (e.do === "rest") { p.wait(1100); if (p.see.place && !down) quiet += 1100; }
      if (e.do === "down") { p.consent.down("p", "other", { pointer: true }); down = true; }
      if (e.do === "up") { p.consent.up("p"); down = false; }
      if (e.do === "lost") { p.consent.lost(); down = false; }
      if (e.do === "cover") { p.cover(); quiet = 0; wasAwake = false; }
      if (e.do === "show" || e.do === "move") { if (e.do === "move") y += 40; p.uncover([10, y, 200, y + 40]); quiet = 0; wasAwake = false; }
      if (e.do === "held") expect(p.key("box", true)).toBe(false);
      if (e.do === "tap" || e.do === "key" || e.do === "bare") {
        const yes = e.do === "tap" ? p.tap() : e.do === "key" ? p.key() : (p.consent.click("yes", false), p.consent.agrees(p.bill));
        if (yes) { agreed++; expect(ripe() && p.see.place !== null).toBe(true); wasAwake = true; }
        if (e.do === "tap") down = false;
      }
      if (["down", "up", "lost", "held", "tap", "key", "bare"].includes(e.do)) { if (p.consent.openState() === "awake") wasAwake = true; else { quiet = 0; wasAwake = false; } }
      if (e.do === "held" || e.do === "key") { p.consent.up("Enter"); }
    }
    // And whatever happened, a user who lets go and looks is never stuck.
    p.consent.up("p"); p.consent.up("Enter"); p.uncover(); p.wait(1000);
    expect(p.tap()).toBe(true);
  }), { numRuns: 3000 });
  expect(agreed).toBeGreaterThan(200);
});
