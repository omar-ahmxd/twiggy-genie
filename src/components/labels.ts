import type { publicUser } from "@/http/api";

/* Types only from the server. The Record types make a missing or misspelt value a compile error. */
export type Profile = ReturnType<typeof publicUser>;
type Allergen = Profile["allergens"][number];

export const DIET_LABELS: Record<Profile["diet"], string> = {
  veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Non-vegetarian",
};
export const ALLERGEN_LABELS: Record<Allergen, string> = {
  dairy: "Dairy", gluten: "Gluten", soy: "Soy", peanut: "Peanut", tree_nut: "Tree nuts", egg: "Egg", shellfish: "Shellfish",
};
/** "peanut, tree nuts". Foods that are no listed allergen, such as garlic, stay as they are. */
export const foodList = (foods: string[]) => foods.map((f) => (ALLERGEN_LABELS[f as Allergen] ?? f).toLowerCase()).join(", ");
export const keysOf = <K extends string>(record: Record<K, unknown>) => Object.keys(record) as K[];

export const rupees = (amount: number) => `₹${amount.toLocaleString("en-IN")}`;

export const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });

/** Sentences from the server hold plain numbers. This writes their amounts like every other amount: ₹2,744. */
export const withCommas = (text: string) => text.replace(/₹(\d{4,})(?![\d,])/g, (_, digits) => rupees(Number(digits)));

/** Server warnings are written for agents ("reason: text about the user"). This turns one towards the reader. */
export const plainWarning = (warning: string) =>
  withCommas(warning.replace(/^[a-z_]+: /, "").replace(/ ?Tell the user\.$/, "").replace(/\b(the user's)\b/gi, "your"));
