import { describe, expect, it } from "vitest";
import { blockedIn, explainChange, explainRefusal, type Refusal } from "../src/components/chat/refusals";
import type { CartOut } from "../src/contracts";

const line = (dish_id: string, name: string, unit_price = 100, quantity = 1) => ({ dish_id, name, unit_price, quantity, line_total: unit_price * quantity });
const cart = (items: CartOut["items"], max_total: number | null = null): CartOut => ({
  restaurant_id: "R1", restaurant_name: "Sweet Corner 85", items, total: items.reduce((s, i) => s + i.line_total, 0), max_total, budget: 500, eta_minutes: 20,
});
const user = { diet: "jain" as const, allergens: ["peanut", "tree_nut"] as ("peanut" | "tree_nut")[] };
const dosa = line("D1", "Masala Dosa"), chikki = line("D2", "Peanut Chikki"), rice = line("D3", "Jeera Rice");
const menu: Parameters<typeof blockedIn>[1] = [
  { id: "D1", blocked_by: ["diet"], allergens: [] }, { id: "D2", blocked_by: ["allergen", "diet"], allergens: ["peanut", "dairy"] },
  { id: "D3", blocked_by: [], allergens: [] }, { id: "D4", blocked_by: ["diet"], allergens: [] },
];

describe("dishes in the cart that this user may not have", () => {
  it("finds every one, with the reason, and nothing else from the menu", () => {
    expect(blockedIn(cart([dosa, chikki, rice]), menu)).toEqual([
      { id: "D1", name: "Masala Dosa", allergens: null }, { id: "D2", name: "Peanut Chikki", allergens: ["peanut", "dairy"] },
    ]);
  });
});

describe("a refusal in words for the person", () => {
  const say = (refusal: Parameters<typeof explainRefusal>[0], c = cart([dosa]), blocked = blockedIn(c, menu)) => explainRefusal(refusal, { cart: c, blocked, user });
  it("diet: names the dish and the diet", () => {
    expect(say({ reason: "diet", message: "Masala Dosa does not fit the user's jain diet." })).toBe("Masala Dosa does not fit your Jain diet. Remove it to go on.");
  });
  it("allergen: names only what this user is allergic to", () => {
    expect(say({ reason: "allergen" }, cart([chikki]))).toBe("Peanut Chikki contains peanut, which you are allergic to. Remove it to go on.");
  });
  it("two dishes", () => {
    expect(say({ reason: "allergen" }, cart([dosa, chikki]))).toBe("Masala Dosa does not fit your Jain diet. Peanut Chikki contains peanut, which you are allergic to. Remove them to go on.");
  });
  it("a closed restaurant", () => {
    expect(say({ reason: "restaurant_closed" }, cart([rice]))).toBe("Sweet Corner 85 is closed and cannot take orders. Empty your cart to order from another restaurant.");
  });
  it("over the limit", () => {
    expect(say({ reason: "over_max_total" }, cart([line("D3", "Jeera Rice", 1400, 2)], 2000))).toBe("Your cart costs ₹2,800, above your limit of ₹2,000. Remove something, or tell Genie a higher limit.");
  });
  it("without the menu, and for reasons it does not know, it still speaks to you", () => {
    expect(say({ reason: "diet", message: "Masala Dosa does not fit the user's jain diet." }, cart([dosa]), [])).toBe("Masala Dosa does not fit your jain diet.");
    expect(say({ reason: "new_reason", message: "The user's address is far away." }, cart([rice]), [])).toBe("Your address is far away.");
    expect(say({}, cart([rice]), [])).toBe("This cart cannot be ordered.");
  });
});

describe("a change of quantity that was refused", () => {
  const say = (refusal: Refusal, max: number | null = 300) => explainChange(refusal, { cart: cart([line("D3", "Jeera Rice", 100, 2)], max), dishId: "D3", quantity: 21, user });
  it("over the limit: says what it would have cost", () => expect(say({ reason: "over_max_total" })).toBe("That would cost ₹2,100, above your limit of ₹300."));
  it("allergen and diet", () => {
    expect(say({ reason: "allergen", offending: ["tree_nut"] })).toBe("Jeera Rice contains tree nuts, which you are allergic to.");
    expect(say({ reason: "diet", offending: ["D3"] })).toBe("Jeera Rice does not fit your Jain diet.");
  });
  it("the dish has gone meanwhile", () => expect(say({ reason: "not_in_cart", offending: ["D3"], message: "Nothing changed. The cart has: 1 x Idli (D0009)." })).toBe("That dish is no longer in your cart."));
  it("anything else in the server's words", () => expect(say({ reason: "quantity_limit", message: "At most 20 of one dish. This would make 21." })).toBe("At most 20 of one dish. This would make 21."));
});
