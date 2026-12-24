import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, inject } from "vitest";
import { sql, type Running } from "./server";

export const server = inject("server");
export const db = (text: string, values: unknown[] = [], on: Running = server) => sql(on.databaseUrl, text, values);

/* ---------- requests ---------- */

/* eslint-disable-next-line @typescript-eslint/no-explicit-any -- bodies are asserted by the tests */
export type Json = any;
export type Reply = { status: number; headers: Headers; text: string; body: Json; cookies: string[] };
export type Options = {
  method?: string; body?: unknown; raw?: BodyInit; token?: string; cookie?: string;
  headers?: Record<string, string>; on?: Running;
};

const INTERNALS = [
  /pass(word)?_?hash"?\s*:/i, /token_?hash"?\s*:/i, /failed query/i, /\b(select|insert into|update|delete from)\b[^.]*"(users|tokens|carts|orders|dishes|cart_items)"/i,
  /invalid byte sequence/i, /out of range for type/i, /violates .* constraint/i, /node_modules/, /\bat .+\.(ts|js|mjs):\d+/,
  /postgres(ql)?:\/\//i, /CONFIRMATION_SECRET|DATABASE_URL/,
];

/** Every response in this suite passes through here. */
export function assertNoLeak(text: string, on: Running = server) {
  for (const pattern of INTERNALS) expect(text, `leaks ${pattern}`).not.toMatch(pattern);
  expect(text.includes(on.secret), "leaks the confirmation secret").toBe(false);
}

export async function api(route: string, options: Options = {}): Promise<Reply> {
  const { body, raw, token, cookie, on = server } = options;
  const payload = raw ?? (body === undefined ? undefined : JSON.stringify(body));
  const response = await fetch(on.url + route, {
    redirect: "manual", // a redirect is an answer of its own, to be checked by the test
    method: options.method ?? (payload === undefined ? "GET" : "POST"),
    body: payload,
    headers: {
      ...(payload !== undefined && { "Content-Type": "application/json" }),
      ...(token !== undefined && { Authorization: `Bearer ${token}` }),
      ...(cookie !== undefined && { Cookie: cookie }),
      ...options.headers,
    },
  });
  const text = await response.text();
  assertNoLeak(text + JSON.stringify([...response.headers]), on);
  let parsed: Json = null;
  try { parsed = JSON.parse(text); } catch { /* not every reply has a JSON body */ }
  return { status: response.status, headers: response.headers, text, body: parsed, cookies: response.headers.getSetCookie() };
}

/* ---------- users ---------- */

export const PROFILE = { diet: "nonveg", allergens: [] as string[], city: "Bengaluru" };
export async function evalToken(profile: object = {}, on?: Running): Promise<string> {
  const reply = await api("/api/eval/token", { body: { ...PROFILE, ...profile }, on });
  expect(reply.status, reply.text).toBe(200);
  return reply.body.token;
}

export const newEmail = () => `user-${randomUUID()}@example.com`;
export const PASSWORD = "correct horse battery";
export const sessionCookie = (reply: Reply) => reply.cookies.find((c) => c.startsWith("twiggy_session="))!.split(";")[0];

export async function signUp(extra: object = {}, on?: Running) {
  const email = newEmail();
  const reply = await api("/api/auth/signup", { body: { ...PROFILE, email, password: PASSWORD, ...extra }, on });
  expect(reply.status, reply.text).toBe(201);
  return { email, reply, cookie: sessionCookie(reply), id: reply.body.user.id as string };
}

/* ---------- catalogue ---------- */

export type RawDish = { id: string; restaurant_id: string; name: string; veg_type: string; jain_friendly: boolean; allergens: string[]; price: number };
export type RawRestaurant = { id: string; name: string; city: string; cuisine: string; description: string; is_open: boolean };
const load = (file: string) => JSON.parse(readFileSync(path.join(server.dir, "data", file), "utf8"));
export const DISHES: RawDish[] = load("dishes.json");
export const RESTAURANTS: RawRestaurant[] = load("restaurants.json");
export const restaurantOf = (dish: RawDish) => RESTAURANTS.find((r) => r.id === dish.restaurant_id)!;

/** A dish from the dataset that fits, in an open Bengaluru restaurant unless told otherwise. */
export function findDish(test: (dish: RawDish, restaurant: RawRestaurant) => boolean = () => true, open = true, city = "Bengaluru") {
  const found = DISHES.find((d) => { const r = restaurantOf(d); return r.is_open === open && r.city === city && test(d, r); });
  if (!found) throw new Error("No such dish in the dataset");
  return found;
}
export const PLAIN = findDish((d) => d.veg_type === "veg" && d.allergens.length === 0); // 343 rupees

/** A restaurant that belongs to one test, so changing it cannot disturb another. Its name has no number, because search finds a restaurant by its number. */
export async function ownRestaurant(price = 100) {
  const id = `T${randomUUID().slice(0, 8).toUpperCase()}`; // ids are matched in upper case
  await db(`insert into restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
    values ($1, 'Test Kitchen', 'Bengaluru', 'Healthy', 'Test kitchen.', 12.97, 77.59, 4, '10:00-23:00', true, 1)`, [id]);
  await db(`insert into dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
    values ($1, $2, 'Test bowl', 'veg', true, 1, '{}', $3, 10, 4)`, [`${id}-D`, id, price]);
  return { id, dish: `${id}-D` };
}

/* ---------- orders ---------- */

export const add = (token: string, dish_id: string, extra: object = {}) => api("/api/cart", { token, body: { dish_id, ...extra } });
export const preview = (token: string, body: object = {}) => api("/api/orders/preview", { token, body });
export const place = (token: string, confirmation_id: string, extra: object = {}) =>
  api("/api/orders", { token, body: { confirmation_id, ...extra } });

export async function previewed(token: string, dish = PLAIN.id, extra: object = {}): Promise<string> {
  const added = await add(token, dish, extra);
  expect(added.status, added.text).toBe(200);
  const reply = await preview(token);
  expect(reply.status, reply.text).toBe(200);
  return reply.body.confirmation_id;
}

export async function ordered(token: string): Promise<string> {
  const reply = await place(token, await previewed(token));
  expect(reply.status, reply.text).toBe(200);
  return reply.body.order.id;
}

/** Moves an order into the past, since its status depends only on its age. */
export const age = (orderId: string, seconds: number, on?: Running) =>
  db("update orders set placed_at = now() - make_interval(secs => $2) where id = $1", [orderId, seconds], on);

export const orderCount = async (token: string) => (await api("/api/orders", { token })).body.orders.length as number;

type Row = { user_id: string; id: string; cart_hash: string; stage: number; nonce: string; expires_at: Date };
export const ID_LETTERS = "23456789ACDEFHJKMNPQRTVWXY";
/** The formula of ARCHITECTURE.md, written again here so that the server does not check itself. */
function signature(row: Row, secret: string) {
  let rest = BigInt(`0x${createHmac("sha256", secret).update(JSON.stringify(["confirmation-id", row.user_id, row.cart_hash, row.stage, row.nonce, row.expires_at.getTime()])).digest("hex")}`);
  return Array.from({ length: 11 }, () => { const letter = ID_LETTERS[Number(rest % BigInt(26))]; rest /= BigInt(26); return letter; }).join("");
}

/** Changes a stored confirmation and signs it again, as only the holder of the secret and the database could. Returns the new id. */
export async function resign(id: string, change: Partial<Row>, { on = server, secret = on.secret }: { on?: Running; secret?: string } = {}) {
  const [row] = (await db("select * from confirmations where id = $1", [id], on)) as Row[];
  if (Object.keys(change).length === 0 && secret === on.secret) expect(signature(row, secret), "this helper signs in another way than the server").toBe(id);
  const next = { ...row, ...change };
  next.id = signature(next, secret);
  await db("update confirmations set id = $2, user_id = $3, cart_hash = $4, stage = $5, nonce = $6, expires_at = $7 where id = $1",
    [id, next.id, next.user_id, next.cart_hash, next.stage, next.nonce, next.expires_at], on);
  return next.id;
}

export function refused(reply: Reply, status: number, reason: string) {
  expect({ status: reply.status, reason: reply.body?.reason, ok: reply.body?.ok }, reply.text).toEqual({ status, reason, ok: false });
  expect(reply.body.message).toEqual(expect.any(String));
  expect(reply.body.message.length).toBeGreaterThan(5);
}

/* ---------- chat ---------- */

export const says = (text: unknown) => ({ role: "user", parts: [{ type: "text", text }] });
export const replied = (...parts: object[]) => ({ role: "assistant", parts });

/** One turn with Genie. `parts` holds the stream's data, in order. */
export async function chat(auth: Pick<Options, "token" | "cookie" | "headers" | "on">, ...messages: object[]) {
  const reply = await api("/api/chat", { ...auth, body: { messages } });
  const parts: Json[] = reply.text.split("\n\n").flatMap((line) => (line.startsWith("data: {") ? [JSON.parse(line.slice(6))] : []));
  const data = (kind: string): Json => parts.findLast((p) => p.type === `data-${kind}`)?.data;
  return { ...reply, parts, data, error: parts.find((p) => p.type === "error")?.errorText as string | undefined,
    said: parts.filter((p) => p.type === "text-delta").map((p) => p.delta).join(" "), tools: parts.filter((p) => p.type === "data-trace").map((p) => p.data.tool as string) };
}

/* ---------- server-sent events ---------- */

export type Event = { event: string; data: Json; after: number };
export async function openEvents(orderId: string, auth: Pick<Options, "token" | "cookie" | "on">) {
  const abort = new AbortController();
  const started = Date.now();
  const response = await fetch(`${(auth.on ?? server).url}/api/orders/${orderId}/events`, {
    signal: abort.signal,
    headers: {
      "Accept-Encoding": "gzip", ...(auth.token && { Authorization: `Bearer ${auth.token}` }), ...(auth.cookie && { Cookie: auth.cookie }),
    },
  });
  const events: Event[] = [];
  const done = (async () => {
    let buffer = "";
    for await (const chunk of response.body!.pipeThrough(new TextDecoderStream()) as unknown as AsyncIterable<string>) {
      buffer += chunk;
      for (let end; (end = buffer.indexOf("\n\n")) >= 0; buffer = buffer.slice(end + 2)) {
        const lines = buffer.slice(0, end).split("\n");
        const field = (name: string) => lines.find((l) => l.startsWith(`${name}: `))?.slice(name.length + 2);
        if (field("event")) events.push({ event: field("event")!, data: JSON.parse(field("data")!), after: Date.now() - started });
      }
    }
  })();
  done.catch(() => {}); // an abort by the test is not an error
  return { response, events, done, close: () => abort.abort() };
}
