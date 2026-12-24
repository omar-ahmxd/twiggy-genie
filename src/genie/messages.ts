import type { ModelMessage, UIMessage } from "ai";
import type { CartOut, DishOut, OrderOut } from "../contracts";
import type { Language, Request } from "./reading";
import type { WishChange, Wishes } from "./wishes";

export type Option = Pick<DishOut, "id" | "restaurant_id" | "name" | "price" | "spice_level" | "allergens" | "veg_type" | "eta_minutes" | "rating"> &
  { restaurant_name: string; jain_friendly?: boolean };
export type Preview = {
  cart: CartOut; delivery_address: string; confirmation_id: string; expires_at: string; warnings: string[];
  /** True when this is the second question for a large or over-budget order. */
  second: boolean;
  /** What the menu lists for each dish of this bill, and what is left out for this order: from the profile and from this chat. */
  safety?: { dishes: { dish_id: string; allergens: string[] }[]; left_out: string[]; /** Foods of the record that nobody can check: only dish names were compared. */ not_checked?: string[]; diet: string | null };
};

/** "Should I raise your limit?" What happens on a yes: this many of this dish, for this limit. */
export type Raise = {
  dish: Pick<Option, "id" | "restaurant_id" | "name" | "restaurant_name">;
  quantity: number;
  amount: number;
  /** The amount is for one portion, not for the order. */
  each: boolean;
  replaces?: string;
};

/** What a yes to the question does. Only the message directly after the question can say it. A no never does anything. */
type Asks = {
  /** The one way to loosen a wish. */
  change?: WishChange;
  /** What the user asked for, to go on with it after a yes. */
  request?: Request;
  /** Cart dishes to take out. */
  remove?: string[];
  emptyCart?: true;
  /** Foods that may harm somebody. A yes leaves them out, a no does not, and until then no bill holds them. */
  leaveOut?: string[];
  /** Changes to ask about after this one, because an allergy or a diet is never one part of a question. */
  then?: WishChange[];
  /** Orders to cancel: the one a yes cancels, or several to choose from by label. */
  cancel?: { order_id: string; label: string }[];
};

/** The record of standing wishes after this reply, and what else the next turn needs. Not shown. See wishes.ts. */
export type Memory = Wishes & { language: Language; request: Request | null; at: string; /** Shows that the server wrote it. See history.ts. */ seal: string };

export type GenieData = {
  trace: { tool: string; input: unknown; ok: boolean; summary: string; ms: number };
  /** `quantity` is a count the user gave before the dish was known. */
  question: { text: string; chips: string[]; quantity?: number; raise?: Raise; credit?: { text: string; href: string } } & Asks;
  /** `replaces` is the cart dish that the chosen option should take the place of, if any. `quantity` is how many of it fit the limit. */
  options: { dishes: Option[]; replaces?: string; quantity?: number };
  preview: Preview;
  order: OrderOut & { restaurant_name: string };
  cart: CartOut;
  wishes: Memory;
};
export type ModelUsage = { model: string; calls: number; inputTokens: number; cachedInputTokens: number; outputTokens: number };
/** Totals for the turn, and the same per model because a fallback can answer part of it. Cached tokens are included in input tokens. */
export type GenieMetadata = {
  inputTokens: number; outputTokens: number; modelCalls: number; toolCalls: number;
  cachedInputTokens?: number; models?: ModelUsage[];
};
export type GenieMessage = UIMessage<GenieMetadata, GenieData>;

export const textOf = (message: GenieMessage) =>
  message.parts.map((p) => (p.type === "text" ? p.text : "")).join("").trim();

/** Finds a data part in the most recent assistant message only. Older ones no longer count. */
export function fromLastReply<K extends "preview" | "options" | "question">(messages: GenieMessage[], kind: K): GenieData[K] | null {
  const last = messages.findLast((m) => m.role === "assistant");
  const part = last?.parts.findLast((p) => p.type === `data-${kind}`);
  return part ? (part as unknown as { data: GenieData[K] }).data : null;
}

/**
 * A card in the message directly before this one, or null. If a user message lies between, its reply was lost,
 * and nobody knows what it said. Then a yes no longer belongs to the card.
 */
export function cardBefore<K extends "preview" | "question">(messages: GenieMessage[], index: number, kind: K): GenieData[K] | null {
  const before = messages[index - 1];
  return before?.role === "assistant" ? fromLastReply([before], kind) : null;
}

/** The conversation as the model sees it: words, plus short notes for the cards that were shown. */
export function toModelMessages(messages: GenieMessage[], keep = 12): ModelMessage[] {
  return messages.slice(-keep).flatMap((message): ModelMessage[] => {
    if (message.role === "user") return [{ role: "user", content: textOf(message) }];
    const notes = message.parts.flatMap((p) => {
      if (p.type === "data-question") return [p.data.text];
      if (p.type === "data-options") {
        return [`[Options shown: ${p.data.dishes.map((d, i) => `${i + 1}. ${d.name}, ₹${d.price}, ${d.restaurant_name}`).join("; ")}]`];
      }
      if (p.type === "data-preview") return [`[Order preview shown: ${describeCart(p.data.cart)}. Waiting for yes.]`];
      if (p.type === "data-order") return ["[Order placed]"];
      return [];
    });
    const content = [textOf(message), ...notes].filter(Boolean).join("\n");
    return content ? [{ role: "assistant", content }] : [];
  });
}

export const describeCart = (cart: CartOut) => cart.items.length === 0 ? "empty"
  : `${cart.items.map((i) => `${i.quantity} x ${i.name} ₹${i.line_total}`).join(", ")}, total ₹${cart.total}, from ${cart.restaurant_name}`;
