import type { dishes, restaurants, users } from "../db/schema";

export type Restaurant = typeof restaurants.$inferSelect;
export type Dish = typeof dishes.$inferSelect;
export type User = typeof users.$inferSelect;
export type Profile = Pick<User, "diet" | "allergens">;
export type Point = { lat: number; lng: number };
export type CatalogueEntry = { dish: Dish; restaurant: Restaurant };
