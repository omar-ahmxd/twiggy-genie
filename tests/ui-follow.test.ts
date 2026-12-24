import { describe, expect, it } from "vitest";
import { createFollow } from "../src/components/chat/follow";

/* A chat box of 400 px that shows the end of 2000 px. */
function reader() {
  const follow = createFollow(), box = { top: 1600, height: 2000, view: 400 };
  const now = () => ({ ...box });
  follow.resized(now());
  const grow = (px: number) => { box.height += px; if (follow.following()) box.top = box.height - box.view; follow.resized(now()); };
  const move = (px: number) => { box.top = Math.max(0, Math.min(box.height - box.view, box.top + px)); follow.scrolled(now()); };
  return { follow, box, now, grow, move };
}

describe("the chat follows new words", () => {
  it("until the reader goes up, however little and however fast it grows", () => {
    for (const step of [2, 10, 60]) {
      const r = reader();
      for (let i = 0; i < 5; i++) { r.follow.readUp(r.now()); r.grow(20); r.move(-step); r.grow(20); }
      expect(r.box.top).toBe(1600 - 5 * step);
    }
  });
  it("and leaves a slow finger alone, also within 80 px of the end", () => {
    const r = reader();
    r.follow.touch(100, r.now());
    for (let i = 1; i <= 60; i++) { r.follow.touchMoved(100 + i, r.now()); if (i > 6) r.move(-1); r.grow(3); }
    r.follow.touchEnded(r.now());
    r.grow(50);
    expect(r.box.top).toBe(1600 + 18 - 54);
  });
  it("does not start again under a finger that goes back down, only when it lets go", () => {
    const r = reader();
    r.follow.touch(100, r.now()); r.follow.touchMoved(140, r.now()); r.move(-60); r.move(30);
    expect(r.follow.following()).toBe(false);
    r.follow.touchEnded(r.now()); expect(r.follow.following()).toBe(false); // it still ended higher than it began
    r.follow.touch(200, r.now()); r.move(30); expect(r.follow.following()).toBe(false);
    r.follow.touchEnded(r.now()); expect(r.follow.following()).toBe(true);
  });
  it("goes on after a tap that slipped a little", () => {
    const r = reader();
    r.follow.touch(100, r.now()); r.follow.touchMoved(109, r.now()); r.follow.touchEnded(r.now());
    expect(r.follow.following()).toBe(true);
  });
  it("starts again when the reader comes back to the end, or sends something", () => {
    const r = reader();
    r.follow.readUp(r.now()); r.move(-300); expect(r.follow.following()).toBe(false);
    r.move(100); expect(r.follow.following()).toBe(false);
    r.move(200); expect(r.follow.following()).toBe(true);
    r.follow.readUp(r.now()); r.follow.start(); expect(r.follow.following()).toBe(true);
  });
  it("knows the scroll bar from a card that shrinks", () => {
    const bar = reader(); bar.move(-200); expect(bar.follow.following()).toBe(false);
    const card = reader(); card.box.height = 1700; card.move(0); expect(card.box.top).toBe(1300); expect(card.follow.following()).toBe(true);
  });
  it("is not switched off at the top of a chat that does not scroll yet", () => {
    const f = createFollow(); f.readUp({ top: 0, height: 300, view: 400 }); expect(f.following()).toBe(true);
  });
});
