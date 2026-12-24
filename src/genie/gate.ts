import type { ToolOutput } from "../contracts";
import type { Allergen } from "../core/allergens";
import type { User } from "../core/types";
import type { Basket } from "./basket";
import { dietAllows, foodInName, type Wishes } from "./wishes";

/** Why a dish that is in the cart cannot be ordered. */
export type Fault = { dish_id: string; name: string } & (
  | { why: "allergen"; allergens: Allergen[] } | { why: "diet"; diet: string } | { why: "food"; food: string } | { why: "closed" } | { why: "gone" }
  | { why: "each"; price: number; limit: number }
);
export type Verdict = {
  faults: Fault[]; overBy: { total: number; limit: number } | null;
  /** Dishes with a food that may harm somebody, which the user has not answered yet. */
  unsure: { name: string; foods: string[] }[];
  /** The allergens of each dish as the menu lists them. */
  listed: { dish_id: string; allergens: string[] }[];
};

/**
 * Holds every line of the live cart against the standing wishes and the profile. Every bill and every order goes
 * through here, so it does not matter how a dish got into the cart: by Genie, the cart panel or another MCP client.
 */
export async function checkCart(basket: Basket, w: Wishes, user: User): Promise<Verdict> {
  const { cart } = basket;
  const menu: ToolOutput<"get_menu"> | null = cart.items.length > 0 ? (await basket.menu(cart.restaurant_id!)).result : null;
  const allergensOf = (id: string): string[] => menu?.dishes?.find((d) => d.id === id)?.allergens ?? [];
  const faults = cart.items.flatMap(({ dish_id, name, unit_price }): Fault[] => {
    const base = { dish_id, name };
    const food = foodInName(w.foods, name);
    if (food) return [{ ...base, why: "food", food }];
    if (menu) {
      const dish = menu.dishes?.find((d) => d.id === dish_id);
      if (!dish) return [{ ...base, why: "gone" }];
      const allergens = dish.allergens.filter((a) => w.avoid.includes(a) || user.allergens.includes(a));
      if (allergens.length > 0) return [{ ...base, why: "allergen", allergens }];
      if (!dietAllows(w.diet, dish)) return [{ ...base, why: "diet", diet: w.diet! }];
      if (dish.blocked_by.includes("diet")) return [{ ...base, why: "diet", diet: user.diet }];
      if (!dish.orderable) return [{ ...base, why: "closed" }];
    }
    return w.each !== null && unit_price > w.each ? [{ ...base, why: "each", price: unit_price, limit: w.each }] : [];
  });
  const unsure = cart.items.flatMap(({ dish_id, name }) => {
    const foods = w.unsure.filter((f) => allergensOf(dish_id).includes(f) || foodInName([f], name));
    return foods.length > 0 ? [{ name, foods }] : [];
  });
  return { faults, unsure, listed: cart.items.map(({ dish_id }) => ({ dish_id, allergens: allergensOf(dish_id) })), overBy: w.total !== null && cart.total > w.total ? { total: cart.total, limit: w.total } : null };
}
