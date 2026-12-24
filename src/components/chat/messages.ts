import type { UIMessage } from "ai";
import { isKnownFood } from "@/core/ingredients";
import { CONFIRMATION_TTL_MS } from "@/config";
import { textOf, type GenieData, type GenieMessage, type GenieMetadata } from "@/genie/messages";
import type { CartOut, DishOut } from "@/contracts";
import { rupees, withCommas, type Profile } from "../labels";

/** What the page adds to a chat by itself. The server ignores parts that it does not know. */
type PageData = {
  /** Dishes that keep the cart from being ordered. `empty`: the restaurant is closed, so all of them must go. */
  blocked: { dishes: { id: string; name: string }[]; empty: boolean };
  /** The user pressed Stop. `afterBill`: they were answering a bill, so an order may exist. */
  stopped: { afterBill: boolean };
};
export type ChatMessage = UIMessage<GenieMetadata, GenieData & PageData>;
export type ChatParts = ChatMessage["parts"];

/** The same messages for Genie's own helpers, which do not look at the parts above. */
export const forGenie = (messages: ChatMessage[]) => messages as unknown as GenieMessage[];
export const wordsOf = (message: ChatMessage) => textOf(message as unknown as GenieMessage);

export const callsOf = (message: ChatMessage | undefined) =>
  message?.role === "assistant" ? message.parts.flatMap((p) => (p.type === "data-trace" ? [p.data] : [])) : [];

/** True once a reply has words or a card. Tool calls alone are still waiting. */
export const hasContent = (message: ChatMessage | undefined) =>
  message?.role === "assistant"
  && message.parts.some((p) => (p.type === "text" ? p.text.trim() !== "" : p.type.startsWith("data-") && p.type !== "data-trace"));

/** Orders that this chat has cancelled, so that their cards change with the reply and not some seconds later. */
export function cancelledOrders(messages: ChatMessage[]): Set<string> {
  return new Set(messages.flatMap(callsOf).flatMap(({ tool, ok, input }) => {
    const id = (input as { order_id?: unknown } | null)?.order_id;
    return tool === "cancel_order" && ok && typeof id === "string" ? [id] : [];
  }));
}

/** Notes in the chat that the last reply was stopped. The note is saved with the chat, so it survives a reload. */
export function markStopped(messages: ChatMessage[]): ChatMessage[] {
  const asked = messages.findLastIndex((m) => m.role === "user");
  const reply = messages.slice(asked + 1).at(-1);
  if (reply?.parts.some((p) => p.type === "data-stopped" || p.type === "data-order")) return messages;
  const before = messages.slice(0, asked).findLast((m) => m.role === "assistant");
  const note = { type: "data-stopped" as const, data: { afterBill: before?.parts.some((p) => p.type === "data-preview") ?? false } };
  if (!reply) return [...messages, { id: crypto.randomUUID(), role: "assistant", parts: [note] }];
  return messages.map((m) => (m === reply ? { ...m, parts: [...m.parts, note] } : m));
}

/** The bill that the user's last message answers, if any. */
export function answeredBill(messages: ChatMessage[]): GenieData["preview"] | null {
  const asked = messages.findLastIndex((m) => m.role === "user");
  const part = messages[asked - 1]?.parts.findLast((p) => p.type === "data-preview");
  return part?.type === "data-preview" ? part.data : null;
}

const linesOf = (items: { dish_id: string; quantity: number }[]) => items.map((i) => `${i.dish_id}:${i.quantity}`).sort().join();
/** The order that a yes to this bill placed. Both times are the server's. */
export const orderFor = <O extends GenieData["order"]>(orders: O[], bill: GenieData["preview"]): O | undefined =>
  orders.find((o) => o.status !== "CANCELLED" && linesOf(o.items) === linesOf(bill.cart.items) && Date.parse(o.placed_at) >= Date.parse(bill.expires_at) - CONFIRMATION_TTL_MS);

/** Puts the order in place of a reply that never arrived. */
export function withFoundOrder(messages: ChatMessage[], order: GenieData["order"]): ChatMessage[] {
  const asked = messages.findLastIndex((m) => m.role === "user");
  const parts: ChatParts = [{ type: "text", text: "The connection broke, but your order was placed." }, { type: "data-order", data: order }];
  return [...messages.slice(0, asked + 1), { id: crypto.randomUUID(), role: "assistant", parts }];
}

/** A yes to these changes a rule, the cart or an order. Other questions only ask what to look for. */
export const changesSomething = (q: GenieData["question"]) => Boolean(q.raise || q.change || q.leaveOut || q.remove || q.emptyCart || q.cancel);

/** For a bill that the page fetched by itself: the same facts that Genie puts on its own bills. */
export function safetyOf(
  cart: Pick<CartOut, "items">, menu: Pick<DishOut, "id" | "allergens">[], user: Pick<Profile, "diet" | "allergens">, messages: ChatMessage[],
): GenieData["preview"]["safety"] & object {
  const wishes = messages.flatMap((m) => m.parts.flatMap((p) => (p.type === "data-wishes" ? [p.data] : []))).at(-1);
  return {
    dishes: cart.items.flatMap(({ dish_id }) => menu.filter((d) => d.id === dish_id).map((d) => ({ dish_id, allergens: d.allergens }))),
    left_out: [...new Set<string>([...user.allergens, ...(wishes?.avoid ?? []), ...(wishes?.foods ?? []).filter(isKnownFood)])],
    ...((wishes?.foods ?? []).some((f) => !isKnownFood(f)) && { not_checked: (wishes?.foods ?? []).filter((f) => !isKnownFood(f)) }),
    diet: user.diet,
  };
}

/** One reply as a sentence or two, for screen readers and spoken replies. */
export function summarise(message: ChatMessage): string {
  const words = message.parts.flatMap((p) => (p.type === "text" && p.text.trim() ? [p.text.trim().replaceAll("**", "")] : []));
  const notes = message.parts.flatMap((p) => {
    if (p.type === "data-question") return [p.data.text];
    if (p.type === "data-options") return [`Options: ${p.data.dishes.map((d) => `${d.name}, ${rupees(d.price)}`).join("; ")}.`];
    if (p.type === "data-preview") {
      const bill = `Your bill from ${p.data.cart.restaurant_name} is ${rupees(p.data.cart.total)}.`;
      return [p.data.second ? `${bill} This is a second check.` : bill, ...(words.some((w) => /\b(yes|haan)\b/i.test(w)) ? [] : ["Say yes to order."])];
    }
    return [];
  });
  return withCommas([...words, ...notes].join(" "));
}
