import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Preview } from "../src/genie/messages";
import { changesSomething, safetyOf, type ChatMessage } from "../src/components/chat/messages";
import { PreviewCard } from "../src/components/chat/preview-card";

const cart = {
  restaurant_id: "R1", restaurant_name: "Made-up Kitchen", total: 430, eta_minutes: 20, budget: null, max_total: null,
  items: [{ dish_id: "D1", name: "Test Curry", quantity: 2, unit_price: 200, line_total: 400 }, { dish_id: "D2", name: "Test Rice", quantity: 1, unit_price: 30, line_total: 30 }],
} as unknown as Preview["cart"];
const bill = (change: Partial<Preview> = {}): Preview => ({
  cart, delivery_address: "1 Test Lane", confirmation_id: "c1", expires_at: "2026-12-23T00:00:00Z", warnings: [], second: false,
  safety: { dishes: [{ dish_id: "D1", allergens: ["peanut", "tree_nut"] }, { dish_id: "D2", allergens: [] }], left_out: ["shellfish", "garlic"], diet: "veg" }, ...change,
});
const show = (preview: Preview) => renderToStaticMarkup(createElement(PreviewCard, { preview, active: true, changed: false, onAnswer: () => {}, onRefresh: async () => null }));
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("the bill", () => {
  it.each([false, true])("says what each dish contains and what is left out (second check: %s)", (second) => {
    const text = words(show(bill({ second })));
    expect(text).toMatch(/Test Curry Contains: peanut, tree nuts .*Test Rice No listed allergens/);
    expect(text).toMatch(/Leaving out shellfish, garlic .*Total/);
  });
  it("says that nothing is left out", () => {
    expect(words(show(bill({ safety: { ...bill().safety!, left_out: [] } })))).toContain("Leaving out nothing");
  });
  it("never looks free of allergens when they are not known", () => {
    const unknown = words(show(bill({ safety: undefined }))), half = words(show(bill({ safety: { ...bill().safety!, dishes: [] } })));
    for (const text of [unknown, half]) { expect(text).toContain("Allergens not known here"); expect(text).not.toContain("No listed allergens"); }
    expect(unknown).not.toContain("Leaving out");
  });
  it("has the total right above the buttons, which sleep before anybody could look", () => {
    const html = show(bill({ warnings: ["reconfirmation: The total is high."] }));
    const at = ["The total is high", "Deliver to", ">Total<", "Confirm order"].map((s) => html.indexOf(s));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(html.match(/aria-disabled="true"/g)).toHaveLength(2);
    expect(html).not.toContain("disabled=\"false\"");
  });
});

describe("a bill that the page fetched by itself", () => {
  const said = (avoid: string[], foods: string[]) => ({ id: "m", role: "assistant", parts: [{ type: "data-wishes", data: { avoid, foods } }] }) as unknown as ChatMessage;
  const menu = [{ id: "D1", allergens: ["dairy"] }, { id: "D2", allergens: [] }, { id: "D3", allergens: ["egg"] }] as unknown as Parameters<typeof safetyOf>[1];
  it("takes the allergens from the menu, and what is left out from the profile and the newest record of this chat", () => {
    expect(safetyOf(cart, menu, { diet: "veg", allergens: ["peanut"] }, [said(["egg"], ["onion"]), said(["soy", "peanut"], ["garlic"])]))
      .toEqual({ dishes: [{ dish_id: "D1", allergens: ["dairy"] }, { dish_id: "D2", allergens: [] }], left_out: ["peanut", "soy", "garlic"], diet: "veg" });
  });
  it("leaves out a dish that the menu does not have, so that it shows as not known", () => {
    expect(safetyOf(cart, [], { diet: null as never, allergens: [] }, []).dishes).toEqual([]);
  });
});

it("a question about leaving a food out obeys the rule for agreeing", () => {
  expect(changesSomething({ text: "Should I leave out dairy?", chips: ["Yes", "No"], leaveOut: ["dairy"] })).toBe(true);
  expect(changesSomething({ text: "Which one?", chips: ["A", "B"] })).toBe(false);
});
