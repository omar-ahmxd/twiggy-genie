import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/components/api";
import { answeredBill, orderFor, summarise, withFoundOrder, type ChatMessage } from "../src/components/chat/messages";

const items = [{ dish_id: "D1", name: "Medu Vada", quantity: 1, unit_price: 138, line_total: 138 }];
const bill = {
  cart: { restaurant_id: "R1", restaurant_name: "Sweet Corner 85", items, total: 138, max_total: null, budget: 500, eta_minutes: 20 },
  delivery_address: "MG Road", confirmation_id: "c1", expires_at: "2026-12-23T10:05:00.000Z", warnings: [], second: false,
};
const order = (change: object = {}) => ({
  id: "o1", status: "PLACED" as const, restaurant_id: "R1", items, total: 138, delivery_address: "MG Road", placed_at: "2026-12-23T10:01:00.000Z", eta_minutes: 20, restaurant_name: "Sweet Corner 85", ...change,
});
const user = (text: string): ChatMessage => ({ id: `u-${text}`, role: "user", parts: [{ type: "text", text }] });
const genie = (...parts: ChatMessage["parts"]): ChatMessage => ({ id: "a", role: "assistant", parts });
const billed = genie({ type: "text", text: "Shall I place this order? Say yes to confirm." }, { type: "data-preview", data: bill });

describe("a reply that never arrived", () => {
  it("belongs to the bill directly before the last message, and to no older one", () => {
    expect(answeredBill([user("dosa"), billed, user("yes")])).toBe(bill);
    expect(answeredBill([user("dosa"), billed, user("yes"), genie()])).toBe(bill); // a half reply
    expect(answeredBill([user("dosa"), billed, user("no"), genie({ type: "text", text: "Okay" }), user("tea")])).toBeNull();
  });
  it("finds the order that this yes placed", () => expect(orderFor([order()], bill)?.id).toBe("o1"));
  it.each([["placed before the bill was made", { placed_at: "2026-12-23T09:59:59.000Z" }], ["cancelled", { status: "CANCELLED" }], ["for something else", { items: [{ ...items[0], quantity: 2 }] }]])("but not one that was %s", (_, change) => {
    expect(orderFor([order(change)], bill)).toBeUndefined();
  });
  it("shows the found order in place of the half reply", () => {
    const chat = withFoundOrder([user("dosa"), billed, user("yes"), genie({ type: "text", text: "Orde" })], order());
    expect(chat).toHaveLength(4);
    expect(chat[3].parts.map((p) => p.type)).toEqual(["text", "data-order"]);
  });
});

describe("what is read aloud", () => {
  it("has a space between sentences and asks for the yes once", () => {
    const heard = summarise(genie({ type: "text", text: "Added one Medu Vada for ₹2138." }, ...billed.parts));
    expect(heard).toBe("Added one Medu Vada for ₹2,138. Shall I place this order? Say yes to confirm. Your bill from Sweet Corner 85 is ₹138.");
  });
  it("still says how to answer a bill that has no words", () => expect(summarise(genie(billed.parts[1]))).toMatch(/ is ₹138\. Say yes to order\.$/));
});

describe("an answer that is not JSON", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const answer = async (fetch: () => Promise<Response>) => { vi.stubGlobal("fetch", fetch); return api("/api/traps/x", "POST"); };
  it("is a problem of the server, not of the connection", async () => {
    expect(await answer(async () => new Response("<h1>Bad gateway</h1>", { status: 502 }))).toMatchObject({ status: 502, data: null, error: "The server had a problem. Please try again." });
    expect((await answer(async () => { throw new TypeError("failed"); })).error).toMatch(/connection/);
  });
});
