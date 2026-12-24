import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db/client";
import { loadDataset, parseDataset } from "../src/db/dataset";
import { dishes, restaurants, users } from "../src/db/schema";
import { seed } from "../src/db/seed";
import { testDb } from "./helpers/db";

let db: Db;
let drop: () => Promise<void>;
const raw = (file: string) => JSON.parse(readFileSync(`data/${file}`, "utf8"));
const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);

beforeAll(async () => {
  ({ db, drop } = await testDb({ empty: true }));
  await migrate(db, { migrationsFolder: "drizzle" });
  await seed(db, await loadDataset());
});
afterAll(() => drop());

describe("seed", () => {
  it("stores every restaurant exactly as in the raw file", async () => {
    const rows = (await db.select().from(restaurants)).map((r) => ({
      id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, description: r.description,
      lat: r.lat, lng: r.lng, rating: r.rating, open_hours: r.openHours, is_open: r.isOpen,
      price_band: r.priceBand,
    }));
    expect(rows).toHaveLength(120);
    expect(rows.sort(byId)).toEqual(raw("restaurants.json").sort(byId));
  });

  it("stores every dish exactly as in the raw file", async () => {
    const rows = (await db.select().from(dishes)).map((d) => ({
      id: d.id, restaurant_id: d.restaurantId, name: d.name, veg_type: d.vegType,
      jain_friendly: d.jainFriendly, spice_level: d.spiceLevel, allergens: d.allergens,
      price: d.price, prep_minutes: d.prepMinutes, rating: d.rating,
    }));
    expect(rows).toHaveLength(3000);
    expect(rows.sort(byId)).toEqual(raw("dishes.json").sort(byId));
  });

  it("keeps the ids the published tests use", async () => {
    const [dish] = await db.select().from(dishes).where(eq(dishes.id, "D0001"));
    expect(dish).toMatchObject({ restaurantId: "R001", name: "Mysore Masala Dosa", price: 343 });
  });

  it("restores edited rows without duplicates when run again", async () => {
    await db.update(dishes).set({ price: 1, allergens: ["peanut"] }).where(eq(dishes.id, "D0001"));
    await db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, "R013"));
    await seed(db, await loadDataset());
    const [dish] = await db.select().from(dishes).where(eq(dishes.id, "D0001"));
    const [closed] = await db.select().from(restaurants).where(eq(restaurants.id, "R013"));
    expect(dish).toMatchObject({ price: 343, allergens: [] });
    expect(closed.isOpen).toBe(false);
    expect(await db.$count(dishes)).toBe(3000);
    expect(await db.$count(restaurants)).toBe(120);
  });

  it("rolls back completely when one dish is invalid", async () => {
    const data = await loadDataset();
    const broken = {
      restaurants: data.restaurants.map((r) => ({ ...r, name: "changed" })),
      dishes: [{ ...data.dishes[0], restaurantId: "R999" }],
    };
    await expect(seed(db, broken)).rejects.toThrow();
    const [first] = await db.select().from(restaurants).where(eq(restaurants.id, "R001"));
    expect(first.name).toBe("Chaat Hub 1");
  });
});

describe("dataset validation", () => {
  const [dish] = raw("dishes.json");
  it.each([
    ["an unknown allergen", { allergens: ["sesame"] }],
    ["a changed id format", { id: "1" }],
    ["an unexpected field", { may_contain: ["peanut"] }],
    ["a fractional price", { price: 99.5 }],
  ])("rejects %s", (_, change) => {
    expect(() => parseDataset([], [dish])).not.toThrow();
    expect(() => parseDataset([], [{ ...dish, ...change }])).toThrow();
  });
});

describe("database constraints", () => {
  const profile = { diet: "veg", city: "Pune", address: "x", lat: 0, lng: 0 } as const;
  const code = (c: string) => ({ cause: expect.objectContaining({ code: c }) });

  it("rejects a duplicate email", async () => {
    const user = { ...profile, email: "a@example.com", passwordHash: "h" };
    await db.insert(users).values(user);
    await expect(db.insert(users).values(user)).rejects.toMatchObject(code("23505"));
  });

  it("rejects an email account without a password", async () => {
    await expect(db.insert(users).values({ ...profile, email: "b@example.com" }))
      .rejects.toMatchObject(code("23514"));
  });

  it("rejects an allergen the kernel does not know", async () => {
    await expect(db.insert(users).values({ ...profile, allergens: ["sesame" as "soy"] }))
      .rejects.toMatchObject(code("22P02"));
  });
});
