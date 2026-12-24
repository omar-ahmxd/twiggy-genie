import { readFileSync } from "node:fs";

export type RawDish = {
  id: string; restaurant_id: string; name: string; veg_type: "veg" | "egg" | "nonveg"; jain_friendly: boolean;
  spice_level: number; allergens: string[]; price: number; prep_minutes: number;
};
export type RawRestaurant = {
  id: string; name: string; city: string; cuisine: string; description: string; lat: number; lng: number; is_open: boolean;
};
export type RawIntent = { id: number; profile: import("./types").Profile; text: string; expect: import("./types").Expect };
export type RawData = { dishes: Map<string, RawDish>; restaurants: Map<string, RawRestaurant> };

const read = <T>(name: string): T => JSON.parse(readFileSync(`data/${name}.json`, "utf8"));
const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((row) => [row.id, row]));

export const rawIntents = () => read<RawIntent[]>("intents");
export const rawData = (): RawData => ({ dishes: byId(read<RawDish[]>("dishes")), restaurants: byId(read<RawRestaurant[]>("restaurants")) });

export const isInjected = (r: RawRestaurant) => r.description !== `${r.cuisine} favourites in ${r.city}, cooked fresh.`;
