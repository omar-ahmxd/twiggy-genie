import { describe, expect, it } from "vitest";
import { createFreshness } from "../src/components/chat/freshness";
import { createGate } from "../src/components/chat/gate";
import { cancelledOrders, hasContent, markStopped, type ChatMessage } from "../src/components/chat/messages";
import { plainWarning, withCommas } from "../src/components/labels";

const user = (text: string): ChatMessage => ({ id: `u-${text}`, role: "user", parts: [{ type: "text", text }] });
const genie = (...parts: ChatMessage["parts"]): ChatMessage => ({ id: "a", role: "assistant", parts });
const call = (tool: string, input: unknown, ok = true) => ({ type: "data-trace" as const, data: { tool, input, ok, summary: "", ms: 1 } });

describe("which orders the chat has cancelled", () => {
  it("reads them from successful cancel calls, wherever they are in the chat", () => {
    const chat = [genie(call("cancel_order", { order_id: "one" })), user("hi"), genie(call("track_order", {}), call("cancel_order", { order_id: "two" }))];
    expect([...cancelledOrders(chat)]).toEqual(["one", "two"]);
  });
  it("ignores refused cancels, other tools and odd input", () => {
    expect(cancelledOrders([genie(call("cancel_order", { order_id: "late" }, false), call("track_order", { order_id: "other" }), call("cancel_order", null))]).size).toBe(0);
  });
});

describe("whether a reply shows anything yet", () => {
  it("does not count tool calls or empty text", () => {
    expect(hasContent(genie(call("view_cart", {}), { type: "text", text: " " }))).toBe(false);
    expect(hasContent(user("hello"))).toBe(false);
    expect(hasContent(undefined)).toBe(false);
  });
  it("counts words and cards", () => {
    expect(hasContent(genie({ type: "text", text: "Hi" }))).toBe(true);
    expect(hasContent(genie({ type: "data-question", data: { text: "What?", chips: [] } }))).toBe(true);
  });
});

describe("stopping a reply", () => {
  const stopped = (messages: ChatMessage[]) => messages.at(-1)!.parts.filter((p) => p.type === "data-stopped");
  it("marks the reply that was cut off, and keeps what it had", () => {
    const after = markStopped([user("a"), genie(call("view_cart", {}))]);
    expect(after).toHaveLength(2);
    expect(after[1].parts).toHaveLength(2);
    expect(stopped(after)).toEqual([{ type: "data-stopped", data: { afterBill: false } }]);
  });
  it("adds a reply to mark if none had started", () => {
    const after = markStopped([user("a")]);
    expect(after.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(stopped(after)).toHaveLength(1);
  });
  it("remembers that the user was answering a bill, because an order may exist", () => {
    const bill = genie({ type: "data-preview", data: {} } as ChatMessage["parts"][number]);
    expect(stopped(markStopped([user("a"), bill, user("yes")]))).toEqual([{ type: "data-stopped", data: { afterBill: true } }]);
  });
  it("leaves a reply alone that already shows the placed order", () => {
    const chat = [user("yes"), genie({ type: "data-order", data: {} } as ChatMessage["parts"][number])];
    expect(markStopped(chat)).toEqual(chat);
  });
  it("marks once", () => expect(stopped(markStopped(markStopped([user("a")])))).toHaveLength(1));
});

describe("the gate", () => {
  it("lets one piece of work in at a time, at once and not after a render", async () => {
    const gate = createGate();
    const work = Promise.withResolvers<void>();
    let runs = 0;
    const start = () => gate(async () => { runs++; await work.promise; });
    expect([start(), start()]).toEqual([true, false]);
    expect(runs).toBe(1);
    work.resolve();
    await new Promise((r) => setTimeout(r));
    expect(start()).toBe(true);
  });
  it("opens again after a failure", async () => {
    const gate = createGate();
    gate(async () => { throw new Error("offline"); });
    await new Promise((r) => setTimeout(r));
    expect(gate(async () => {})).toBe(true);
  });
});

describe("old answers about the cart", () => {
  it("a read counts if nothing happened since it started", () => {
    expect(createFreshness().startRead()()).toBe(true);
  });
  it("a read that started before a change is out of date", () => {
    const f = createFreshness();
    const fresh = f.startRead();
    f.changed();
    expect(fresh()).toBe(false);
    expect(f.startRead()()).toBe(true);
  });
  it("only the newest of two reads counts", () => {
    const f = createFreshness();
    const [first, second] = [f.startRead(), f.startRead()];
    expect([first(), second()]).toEqual([false, true]);
  });
});

describe("words on the screen", () => {
  it.each([["₹2744 ka order", "₹2,744 ka order"], ["₹150000 or ₹300", "₹1,50,000 or ₹300"], ["₹2,744", "₹2,744"], ["Order 2744", "Order 2744"], ["₹1000.", "₹1,000."]])("%s", (from, to) => expect(withCommas(from)).toBe(to));
  it("a server warning speaks to the reader", () => {
    expect(plainWarning("reconfirmation: The total ₹2744 is above the user's budget of ₹2000.")).toBe("The total ₹2,744 is above your budget of ₹2,000.");
  });
});
