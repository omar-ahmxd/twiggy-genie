import { createHmac } from "node:crypto";
import { z } from "zod";
import { cartSchema, dishSchema } from "../contracts";
import type { OrderOut } from "../contracts";
import { CONFIRMATION_TTL_MS, MAX_RUPEES } from "../config";
import { cardBefore, fromLastReply, textOf, type GenieMessage, type Memory, type Preview } from "./messages";
import { isBillQuestion } from "./phrases";
import { NO_REQUEST, readingSchema, requestSchema } from "./reading";
import { afterOrder, NO_WISHES, tightened, wishesSchema, type Wishes } from "./wishes";

/* The chat comes from the browser, so every part of it is checked before anything uses it. A part that does not fit is left out. */

const LONGEST = 2000;
const MOST_UNREAD = 30;
const text = z.string().max(4000);
const count = z.number().int().min(1).max(20);
const amount = z.number().min(1).max(MAX_RUPEES);
const change = z.object({ total: amount.nullable().optional(), each: amount.nullable().optional(), allow: z.array(text).optional(), anyDiet: z.literal(true).optional() });
const option = dishSchema.omit({ jain_friendly: true }).extend({ restaurant_name: text, jain_friendly: z.boolean().optional() });
const memorySchema = wishesSchema.extend({
  language: readingSchema.shape.language.catch("english"), request: requestSchema.nullable().catch(null), at: z.string().catch(""),
});
/** The values, always in the same order, and the message that the reply answered: a copy moved to another place is not ours either. */
const sealOf = (values: object, said: string, secret: string) => createHmac("sha256", secret).update(`genie record\n${JSON.stringify(values)}\n${said}`).digest("base64url");
/** The one way to write the record: through the schema that reads it, so what is written can always be read back. */
export function sealed(memory: Omit<Memory, "seal">, said: string, secret: string): Memory {
  const values = memorySchema.parse(JSON.parse(JSON.stringify(memorySchema.parse(memory))));
  return { ...values, seal: sealOf(values, said, secret) };
}
const PARTS: Record<string, z.ZodType> = {
  "data-wishes": memorySchema.extend({ seal: z.string().catch("") }),
  "data-question": z.object({
    text, chips: z.array(text), quantity: count.optional(),
    raise: z.object({ dish: option.pick({ id: true, restaurant_id: true, name: true, restaurant_name: true }), quantity: count, amount, each: z.boolean(), replaces: text.optional() }).optional(),
    change: change.optional(), then: z.array(change).optional(), leaveOut: z.array(text).optional(),
    request: requestSchema.optional().catch(undefined), remove: z.array(text).optional(), emptyCart: z.literal(true).optional(),
    cancel: z.array(z.object({ order_id: text, label: z.string() })).optional(),
  }),
  "data-options": z.object({ dishes: z.array(option).min(1), replaces: text.optional(), quantity: count.optional() }),
  "data-preview": z.object({ cart: cartSchema, delivery_address: z.string(), confirmation_id: z.string(), expires_at: z.string(), warnings: z.array(z.string()), second: z.boolean(),
    safety: z.object({ dishes: z.array(z.object({ dish_id: z.string(), allergens: z.array(z.string()) })), left_out: z.array(z.string()), not_checked: z.array(z.string()).optional(), diet: z.string().nullable() }).optional().catch(undefined),
  }),
  "data-order": z.looseObject({ id: z.string() }),
};
const part = z.looseObject({ type: z.string() }).transform((p): unknown[] => {
  if (p.type === "text") return typeof p.text === "string" ? [{ type: "text", text: p.text }] : [];
  const read = PARTS[p.type]?.safeParse(p.data);
  return read?.success ? [{ type: p.type, data: read.data }] : [];
});
export const chatRequestSchema = z.object({
  messages: z.array(z.looseObject({ role: z.enum(["user", "assistant"]), parts: z.array(part).max(200) })).min(1).max(200),
}).transform(({ messages }) => ({
  messages: messages.map(({ role, parts }, i) => ({ id: String(i), role, parts: parts.flat() }) as GenieMessage)
    // The newest message is refused when it is too long, and older ones are cut.
    .map((m, i, all) => (i === all.length - 1 || textOf(m).length <= LONGEST ? m : { ...m, parts: [{ type: "text" as const, text: textOf(m).slice(0, LONGEST) }, ...m.parts.filter((p) => p.type !== "text")] })),
}));

type Placed = Pick<OrderOut, "placed_at"> & { items: { dish_id: string; quantity: number }[] };
export const previewedAt = (preview: { expires_at: string }) => Date.parse(preview.expires_at) - CONFIRMATION_TTL_MS;
export const sameItems = (a: Placed["items"], b: Placed["items"]) => {
  const key = (items: Placed["items"]) => items.map((i) => `${i.dish_id}x${i.quantity}`).sort().join();
  return key(a) === key(b);
};

type Copy = { at: number; memory: Memory };
export type Remembered = {
  wishes: Wishes; memory: Memory | null;
  /** The user's last messages, if their replies never arrived. Everything in them still counts. */
  waiting: GenieMessage[];
  /** Older messages that no valid record covers: they could not be read, or their record was changed. Only their wishes count. */
  reread: GenieMessage[];
};

/**
 * The newest record that the server wrote for exactly this place in the chat, and the messages that it does not cover.
 * A copy that was changed or moved adds what it is stricter in, and the messages since the last good one are read again.
 */
export function remember(messages: GenieMessage[], orders: Placed[], secret: string): Remembered {
  const copies = messages.flatMap((m, at): Copy[] => {
    const part = m.role === "assistant" ? m.parts.findLast((p) => p.type === "data-wishes") : undefined;
    return part ? [{ at, memory: (part as { data: Memory }).data }] : [];
  });
  const answered = (at: number) => (messages[at - 1]?.role === "user" ? textOf(messages[at - 1]) : "");
  const isOurs = ({ at, memory: { seal, ...values } }: Copy) => seal === sealOf(values, answered(at), secret);
  const good = copies.findLast(isOurs);
  const from = (good?.at ?? -1) + 1, lastReply = messages.findLastIndex((m) => m.role === "assistant");
  const users = (list: GenieMessage[]) => list.filter((m) => m.role === "user").slice(-MOST_UNREAD);
  const waiting = users(messages.slice(Math.max(from, lastReply + 1), -1)), reread = users(messages.slice(from, Math.max(from, lastReply + 1)));
  const memory = good?.memory ?? null;
  // Limits are for one order. The cart panel can place a bill of this chat too. An order from another chat ends nothing here.
  const bills = messages.flatMap((m) => m.parts.flatMap((p) => (m.role === "assistant" && p.type === "data-preview" ? [p.data] : [])));
  const placed = memory !== null && orders.some((o) => Date.parse(o.placed_at) > Date.parse(memory.at) && bills.some((b) => previewedAt(b) <= Date.parse(o.placed_at) && sameItems(o.items, b.cart.items)));
  const own = memory ? wishesSchema.parse(memory) : NO_WISHES;
  const wishes = copies.filter((c) => c.at >= from).reduce((w, c) => tightened(w, c.memory), placed ? afterOrder(own) : own);
  return { wishes, memory: memory && { ...memory, request: placed ? NO_REQUEST : memory.request }, waiting, reread };
}

/* ---------- what an answer can mean ---------- */

/**
 * The one place that decides what a yes confirms: the bill in the message directly before, and only if that message asks
 * for nothing else. With a question, cards or a question in words beside it, a yes could mean that.
 */
export function billToConfirm(messages: GenieMessage[], index: number): Preview | null {
  const bill = cardBefore(messages, index, "preview");
  const isElse = messages[index - 1]?.parts.some((p) => p.type === "data-question" || p.type === "data-options" || (p.type === "text" && /[?？]/.test(p.text) && !isBillQuestion(p.text)));
  return isElse ? null : bill;
}
/** The bill behind a question or cards that came up while it was waiting. It comes back when they are settled. */
export function billBehind(messages: GenieMessage[], index: number): Preview | null {
  for (const m of messages.slice(0, index).reverse()) {
    if (m.role !== "assistant") continue;
    const has = (type: string) => m.parts.some((p) => p.type === type);
    if (has("data-order")) return null;
    if (has("data-preview")) return fromLastReply([m], "preview");
    if (!has("data-question") && !has("data-options")) return null;
  }
  return null;
}
