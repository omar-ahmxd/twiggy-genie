import type { CartOut, DishOut } from "@/contracts";
import { ALLERGEN_LABELS, DIET_LABELS, plainWarning, rupees, type Profile } from "../labels";

/* The server explains a refusal to an agent. The page says the same to a person, from the reason code. */

export type Refusal = { reason?: string; offending?: string[]; message?: string };
type Rules = Pick<Profile, "diet" | "allergens">;
/** `allergens` is null if the dish breaks the diet only. */
export type BlockedDish = { id: string; name: string; allergens: DishOut["allergens"] | null };

/** Every dish in the cart that this user may not have. A refusal names only the first. */
export function blockedIn(cart: CartOut, menu: { id: string; blocked_by: string[]; allergens: DishOut["allergens"] }[]): BlockedDish[] {
  return cart.items.flatMap(({ dish_id, name }): BlockedDish[] => {
    const dish = menu.find((d) => d.id === dish_id);
    if (dish?.blocked_by.includes("allergen")) return [{ id: dish_id, name, allergens: dish.allergens }];
    return dish?.blocked_by.includes("diet") ? [{ id: dish_id, name, allergens: null }] : [];
  });
}

function whyNot({ name, allergens }: Pick<BlockedDish, "name" | "allergens">, user: Rules): string {
  if (!allergens) return `${name} does not fit your ${DIET_LABELS[user.diet]} diet.`;
  const yours = allergens.filter((a) => user.allergens.includes(a)).map((a) => ALLERGEN_LABELS[a].toLowerCase());
  return `${name} contains ${yours.join(" and ")}, which you are allergic to.`;
}

const fallback = (message: string | undefined, otherwise: string) => {
  const text = message ? plainWarning(message) : otherwise;
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** Why this cart cannot be ordered, and what to do about it. */
export function explainRefusal({ reason, message }: Refusal, { cart, blocked, user }: { cart: CartOut; blocked: BlockedDish[]; user: Rules }): string {
  if (blocked.length > 0) {
    return `${blocked.map((d) => whyNot(d, user)).join(" ")} Remove ${blocked.length === 1 ? "it" : "them"} to go on.`;
  }
  switch (reason) {
    case "empty_cart": return "Your cart is empty.";
    case "restaurant_closed": return `${cart.restaurant_name} is closed and cannot take orders. Empty your cart to order from another restaurant.`;
    case "over_max_total": return `Your cart costs ${rupees(cart.total)}, above your limit of ${rupees(cart.max_total ?? 0)}. Remove something, or tell Genie a higher limit.`;
    default: return fallback(message, "This cart cannot be ordered.");
  }
}

/** Why the number of a dish in the cart did not change. */
export function explainChange({ reason, message, offending = [] }: Refusal, { cart, dishId, quantity, user }: { cart: CartOut; dishId: string; quantity: number; user: Rules }): string {
  const line = cart.items.find((i) => i.dish_id === dishId);
  if (reason === "not_in_cart") return "That dish is no longer in your cart.";
  if (line && reason === "over_max_total" && cart.max_total !== null) {
    return `That would cost ${rupees(cart.total - line.line_total + line.unit_price * quantity)}, above your limit of ${rupees(cart.max_total)}.`;
  }
  if (line && reason === "allergen") return whyNot({ name: line.name, allergens: offending as DishOut["allergens"] }, user);
  if (line && reason === "diet") return whyNot({ name: line.name, allergens: null }, user);
  return fallback(message, "The cart did not change.");
}
