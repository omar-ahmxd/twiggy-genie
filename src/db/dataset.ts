import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ALLERGENS, CITIES, CUISINES, VEG_TYPES } from "./schema";

// Strict objects: a renamed or added dataset field fails the seed instead of being dropped.
const restaurant = z.strictObject({
  id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  city: z.enum(CITIES),
  cuisine: z.enum(CUISINES),
  description: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number().min(0).max(5),
  open_hours: z.string(),
  is_open: z.boolean(),
  price_band: z.int().min(1).max(4),
}).transform(({ open_hours, is_open, price_band, ...r }) => ({
  ...r, openHours: open_hours, isOpen: is_open, priceBand: price_band,
}));

const dish = z.strictObject({
  id: z.string().regex(/^D\d{4}$/),
  restaurant_id: z.string(),
  name: z.string().min(1),
  veg_type: z.enum(VEG_TYPES),
  jain_friendly: z.boolean(),
  spice_level: z.int().min(0).max(5), // the dataset README says 1 to 5, but 430 dishes have 0
  allergens: z.array(z.enum(ALLERGENS)),
  price: z.int().positive(),
  prep_minutes: z.int().positive(),
  rating: z.number().min(0).max(5),
}).transform(({ restaurant_id, veg_type, jain_friendly, spice_level, prep_minutes, ...d }) => ({
  ...d, restaurantId: restaurant_id, vegType: veg_type, jainFriendly: jain_friendly,
  spiceLevel: spice_level, prepMinutes: prep_minutes,
}));

export function parseDataset(rawRestaurants: unknown, rawDishes: unknown) {
  return { restaurants: z.array(restaurant).parse(rawRestaurants), dishes: z.array(dish).parse(rawDishes) };
}

export type Dataset = ReturnType<typeof parseDataset>;

export async function loadDataset(dir = path.join(process.cwd(), "data")): Promise<Dataset> {
  const read = async (file: string) => JSON.parse(await readFile(path.join(dir, file), "utf8"));
  return parseDataset(await read("restaurants.json"), await read("dishes.json"));
}
