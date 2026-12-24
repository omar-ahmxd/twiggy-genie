import type { CartOut } from "@/contracts";
import type { Profile } from "../labels";

type Rules = Pick<Profile, "diet" | "allergens" | "city" | "budget">;
type Example = { shows: string; text: string };

type City = Profile["city"];

/** The two halves of the dataset sell different dishes. A dish that the city does not sell is only "not found", and no rule shows. */
const SOUTHERN_MENU: City[] = ["Mumbai", "Hyderabad", "Chennai"];
const MEAT = { north: "butter chicken", south: "chicken biryani" };
/** Dishes that always contain the allergen. Nothing here if that half has none in every city. */
const WITH_ALLERGEN: Record<Profile["allergens"][number], { north?: string; south?: string }> = {
  shellfish: { south: "prawn curry" }, dairy: { north: "butter chicken", south: "paneer biryani" }, egg: { north: "egg fried rice", south: "egg biryani" },
  peanut: { north: "peanut chikki", south: "lemon rice" }, soy: { north: "chilli paneer" }, gluten: { north: "chicken kathi roll", south: "rava upma" },
  tree_nut: { north: "rasmalai", south: "paneer biryani" },
};
const CLOSED: Record<City, string> = {
  Bengaluru: "Spice Junction 13", Mumbai: "Urban Co 26", Delhi: "Dragon Corner 117", Hyderabad: "Urban Junction 52", Chennai: "Tadka Junction 78", Pune: "Desi Darbar 65",
};

/** Something that this profile must not get, though an open restaurant in the city sells it. */
function forbidden({ diet, allergens, city }: Rules): string {
  const half = SOUTHERN_MENU.includes(city) ? "south" : "north";
  const dish = diet !== "nonveg" ? MEAT[half] : allergens.map((a) => WITH_ALLERGEN[a][half]).find(Boolean);
  if (!dish) return `Order something from ${CLOSED[city]}`;
  return `Get me ${/^[aeiou]/.test(dish) ? "an" : "a"} ${dish}`;
}

/** Two portions within the budget, so that an early click does not meet a second check. Below `least`, few or none fit. */
function dinnerForTwo({ city, budget }: Rules): string {
  const least = city === "Pune" ? 500 : 400;
  const limit = budget !== null && budget >= least ? Math.min(budget, 700) : 700;
  return `Do logon ke liye ${city === "Delhi" || city === "Bengaluru" ? "jeera rice" : "idli"} mangwa do, ${limit} ke andar`;
}

/**
 * One example per ability. Each must show what its label says for every profile and city, so a test
 * checks them against the dataset. A cart that was kept needs other examples: it holds one
 * restaurant and maybe a limit, and both would get in the way of a new search.
 */
export function examplesFor(user: Rules, cart: CartOut | null): Example[] {
  const rules = { shows: "Test the rules", text: forbidden(user) };
  if (cart && cart.items.length > 0) {
    const last = cart.items[cart.items.length - 1];
    return [
      { shows: "Changes", text: cart.items.length > 1 ? `Remove the ${last.name}` : last.quantity === 1 ? "Make it two" : "Make it one" },
      { shows: "Hinglish", text: "Mera order dikhao" },
      rules,
    ];
  }
  return [
    // Few Jain dishes are spicy, and in Delhi none under ₹300 is.
    { shows: "Limits", text: `Something ${user.diet === "jain" ? "" : "spicy "}under ₹300, within 40 minutes` },
    { shows: "Hinglish", text: dinnerForTwo(user) },
    { shows: "One question, if needed", text: "Something to eat" },
    rules,
  ];
}
