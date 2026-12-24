import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { CONFIRMATION_TTL_MS } from "../config";

export type HashableCart = {
  address: string;
  lat: number;
  lng: number;
  total: number;
  lines: { dishId: string; quantity: number; unitPrice: number }[];
};

/** Independent of line order. Changes if any dish, quantity, price, total, address or delivery point changes. */
export function hashCart(cart: HashableCart): string {
  const lines = cart.lines
    .map((l) => [l.dishId, l.quantity, l.unitPrice] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return createHash("sha256").update(JSON.stringify([cart.address, cart.lat, cart.lng, cart.total, lines])).digest("hex");
}

/** No 0 O, 1 I L, 2 Z, 5 S, 6 G, 8 B or U V pairs. A language model has to copy this without a mistake. */
const LETTERS = "23456789ACDEFHJKMNPQRTVWXY";
const LENGTH = 11; // 26^11 is 51.7 bits
const SHAPE = new RegExp(`^[${LETTERS}]{${LENGTH}}$`, "i");

/** What a confirmation promises. The id is a keyed hash of all of it, so none of it can be changed. */
type Facts = { userId: string; cartHash: string; stage: number; nonce: string; expiresAt: Date };

function sign({ userId, cartHash, stage, nonce, expiresAt }: Facts, secret: string): string {
  // JSON keeps the fields apart. The first one names the purpose: the rate limiter signs with the same secret.
  const text = JSON.stringify(["confirmation-id", userId, cartHash, stage, nonce, expiresAt.getTime()]);
  let number = BigInt(`0x${createHmac("sha256", secret).update(text).digest("hex")}`);
  let id = "";
  for (; id.length < LENGTH; number /= BigInt(LETTERS.length)) id += LETTERS[Number(number % BigInt(LETTERS.length))];
  return id;
}

export function newConfirmation(input: Pick<Facts, "userId" | "cartHash"> & { stage: 1 | 2 }, secret: string, now: Date, nonce: string = randomUUID()) {
  const facts = { ...input, nonce, expiresAt: new Date(now.getTime() + CONFIRMATION_TTL_MS) };
  return { ...facts, id: sign(facts, secret) };
}

/** The one spelling of an id. Case, spaces and hyphens do not matter. Null if it cannot be an id. */
export function normaliseId(text: string): string | null {
  const id = text.replace(/[\s-]/g, "");
  return SHAPE.test(id) ? id.toUpperCase() : null;
}

/** False if any part of a stored row was not written by us. Expiry and use are checked by place_order. */
export function isGenuine(row: Facts & { id: string }, secret: string): boolean {
  const [expected, given] = [Buffer.from(sign(row, secret)), Buffer.from(row.id)];
  return given.length === expected.length && timingSafeEqual(given, expected);
}
