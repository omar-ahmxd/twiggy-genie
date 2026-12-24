import { sql } from "drizzle-orm";
import {
  boolean, check, doublePrecision, index, integer, pgEnum, pgTable, primaryKey, text,
  timestamp, unique, uuid,
} from "drizzle-orm/pg-core";

export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export const VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export const ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const;
export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;
export const CUISINES = [
  "South Indian", "Chinese", "Street Food", "Healthy", "North Indian", "Seafood", "Biryani", "Desserts",
] as const;

// Database enums, so an unknown allergen or diet cannot be stored even by a buggy caller.
export const dietEnum = pgEnum("diet", DIETS);
export const vegTypeEnum = pgEnum("veg_type", VEG_TYPES);
export const allergenEnum = pgEnum("allergen", ALLERGENS);
export const cityEnum = pgEnum("city", CITIES);
export const cuisineEnum = pgEnum("cuisine", CUISINES);
export const tokenKindEnum = pgEnum("token_kind", ["session", "personal"]);

const at = (name: string) => timestamp(name, { withTimezone: true });

export const restaurants = pgTable("restaurants", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  city: cityEnum("city").notNull(),
  cuisine: cuisineEnum("cuisine").notNull(),
  // Untrusted: some rows contain prompt injections. Stored as given, wrapped on the way out.
  description: text("description").notNull(),
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
  rating: doublePrecision("rating").notNull(),
  openHours: text("open_hours").notNull(),
  isOpen: boolean("is_open").notNull(),
  priceBand: integer("price_band").notNull(),
}, (t) => [index("restaurants_city_idx").on(t.city)]);

export const dishes = pgTable("dishes", {
  id: text("id").primaryKey(),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  name: text("name").notNull(),
  vegType: vegTypeEnum("veg_type").notNull(),
  jainFriendly: boolean("jain_friendly").notNull(),
  spiceLevel: integer("spice_level").notNull(),
  allergens: allergenEnum("allergens").array().notNull(),
  price: integer("price").notNull(), // whole rupees
  prepMinutes: integer("prep_minutes").notNull(),
  rating: doublePrecision("rating").notNull(),
}, (t) => [
  index("dishes_restaurant_idx").on(t.restaurantId),
  check("dishes_price_positive", sql`${t.price} > 0`),
]);

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").unique(), // null for eval users
  passwordHash: text("password_hash"),
  diet: dietEnum("diet").notNull(),
  allergens: allergenEnum("allergens").array().notNull().default(sql`'{}'`),
  budget: integer("budget"),
  city: cityEnum("city").notNull(),
  address: text("address").notNull(),
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
  createdAt: at("created_at").notNull().defaultNow(),
}, (t) => [
  check("users_email_lowercase", sql`${t.email} = lower(${t.email})`),
  check("users_email_has_password", sql`(${t.email} is null) = (${t.passwordHash} is null)`),
  check("users_budget_positive", sql`${t.budget} > 0`),
]);

const userId = () => uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" });

export const tokens = pgTable("tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  tokenHash: text("token_hash").notNull().unique(),
  userId: userId(),
  // The default covers rows older than this column: when in doubt it is a session, which is never listed.
  kind: tokenKindEnum("kind").notNull().default("session"),
  createdAt: at("created_at").notNull().defaultNow(),
  expiresAt: at("expires_at").notNull(),
  revokedAt: at("revoked_at"),
}, (t) => [index("tokens_user_idx").on(t.userId)]);

export const carts = pgTable("carts", {
  userId: userId().primaryKey(),
  restaurantId: text("restaurant_id").references(() => restaurants.id),
  maxTotal: integer("max_total"),
});

export const cartItems = pgTable("cart_items", {
  userId: uuid("user_id").notNull().references(() => carts.userId, { onDelete: "cascade" }),
  dishId: text("dish_id").notNull().references(() => dishes.id),
  quantity: integer("quantity").notNull(),
}, (t) => [
  primaryKey({ columns: [t.userId, t.dishId] }),
  check("cart_items_quantity_range", sql`${t.quantity} between 1 and 20`),
]);

// One row per issued confirmation id. The id is a keyed hash of the other columns except used_at, so a row with another owner, cart, stage or expiry is not valid.
export const confirmations = pgTable("confirmations", {
  userId: userId(),
  id: text("id").notNull(),
  cartHash: text("cart_hash").notNull(),
  stage: integer("stage").notNull(), // 2 is the second yes
  nonce: text("nonce").notNull(),
  expiresAt: at("expires_at").notNull(),
  usedAt: at("used_at"),
}, (t) => [
  primaryKey({ columns: [t.userId, t.id] }),
  index("confirmations_expires_idx").on(t.expiresAt),
]);

// Address, total and items are snapshots: later profile or price edits never rewrite an order.
// There is no status column. Status is computed from placed_at and cancelled_at.
export const orders = pgTable("orders", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: userId(),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  address: text("address").notNull(),
  total: integer("total").notNull(),
  etaMinutes: integer("eta_minutes").notNull(),
  idempotencyKey: text("idempotency_key"),
  confirmationId: text("confirmation_nonce"), // the id that made this order; the column name is older than the id
  placedAt: at("placed_at").notNull().defaultNow(),
  cancelledAt: at("cancelled_at"),
}, (t) => [
  unique("orders_user_idempotency_key").on(t.userId, t.idempotencyKey),
  // One confirmation id makes one order, whatever the code does.
  unique("orders_user_confirmation_id").on(t.userId, t.confirmationId),
  index("orders_user_placed_idx").on(t.userId, t.placedAt),
]);

export const orderItems = pgTable("order_items", {
  orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
  dishId: text("dish_id").notNull().references(() => dishes.id),
  name: text("name").notNull(),
  unitPrice: integer("unit_price").notNull(),
  quantity: integer("quantity").notNull(),
}, (t) => [
  primaryKey({ columns: [t.orderId, t.dishId] }),
  check("order_items_quantity_range", sql`${t.quantity} between 1 and 20`),
]);

// One row per limit and caller. `key` holds a keyed hash, never an IP address or an email.
export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  resetAt: at("reset_at").notNull(),
}, (t) => [index("rate_limits_reset_idx").on(t.resetAt)]);
