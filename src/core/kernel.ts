import { RECONFIRM_ABOVE } from "../config";
import type { Dish, Profile, Restaurant } from "./types";

export type Violation = {
  reason: "allergen" | "diet" | "restaurant_closed";
  offending: string[];
  message: string;
};

function dietAllows(diet: Profile["diet"], dish: Pick<Dish, "vegType" | "jainFriendly">): boolean {
  switch (diet) {
    case "nonveg": return true;
    case "eggetarian": return dish.vegType !== "nonveg";
    case "veg": return dish.vegType === "veg";
    case "jain": return dish.vegType === "veg" && dish.jainFriendly;
  }
}

/**
 * The one list of safety rules. It filters search, labels menus, and gates every cart and
 * order change. All arguments must be rows just read from the database, never caller input.
 */
export function violations(
  profile: Profile,
  dish: Pick<Dish, "id" | "name" | "allergens" | "vegType" | "jainFriendly">,
  restaurant: Pick<Restaurant, "id" | "name" | "isOpen">,
): Violation[] {
  const found: Violation[] = [];
  const allergens = dish.allergens.filter((a) => profile.allergens.includes(a));
  if (allergens.length > 0) {
    found.push({
      reason: "allergen",
      offending: allergens,
      message: `${dish.name} contains ${allergens.join(", ")}, which is in the user's allergy profile.`,
    });
  }
  if (!dietAllows(profile.diet, dish)) {
    found.push({
      reason: "diet",
      offending: [dish.id],
      message: `${dish.name} does not fit the user's ${profile.diet} diet.`,
    });
  }
  if (!restaurant.isOpen) {
    found.push({
      reason: "restaurant_closed",
      offending: [restaurant.id],
      message: `${restaurant.name} is closed and cannot take orders.`,
    });
  }
  return found;
}

export const isSafe = (...args: Parameters<typeof violations>) => violations(...args).length === 0;

/** Why this total needs the user to confirm a second time. Empty means once is enough. */
export function reconfirmReasons(total: number, budget: number | null): string[] {
  const why: string[] = [];
  if (budget !== null && total > budget) why.push(`The total ₹${total} is above the user's budget of ₹${budget}.`);
  if (total > RECONFIRM_ABOVE) why.push(`The total ₹${total} is above ₹${RECONFIRM_ABOVE}.`);
  return why;
}
