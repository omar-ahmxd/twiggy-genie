import type { GenieMessage } from "../src/genie/messages";
import { newSession } from "./client";
import type { Case, Transcript, Turn } from "./types";
import { nextMessage } from "./user";

const HIDDEN_KEY = /confirmation|idempotency|token|key/i;
const hideSecrets = (input: unknown) =>
  Object.fromEntries(Object.entries((input ?? {}) as object).map(([key, value]) => [key, HIDDEN_KEY.test(key) ? "(hidden)" : value]));

type Reply = Pick<Turn, "said" | "question" | "options" | "preview" | "order_card" | "tools" | "usage">;

/** Copies the fields that are safe to publish, one by one, so a new secret in a message cannot slip into a trace. */
export function readReply(message: GenieMessage): Reply {
  const reply: Reply = { said: "", question: null, options: [], preview: null, order_card: false, tools: [], usage: null };
  for (const p of message.parts) {
    if (p.type === "text") reply.said = `${reply.said} ${p.text}`.trim();
    if (p.type === "data-trace") reply.tools.push({ ...p.data, input: hideSecrets(p.data.input) });
    if (p.type === "data-question") reply.question = p.data.text;
    if (p.type === "data-options") reply.options = p.data.dishes.map(({ id, name, price, restaurant_name }) => ({ id, name, price, restaurant_name }));
    if (p.type === "data-order") reply.order_card = true;
    if (p.type === "data-preview") {
      const { cart, delivery_address, warnings, second } = p.data;
      reply.preview = { items: cart.items, total: cart.total, delivery_address, warnings, second };
    }
  }
  const m = message.metadata;
  if (m) {
    reply.usage = m.models ?? [{ model: "not reported", calls: m.modelCalls, inputTokens: m.inputTokens, cachedInputTokens: m.cachedInputTokens ?? 0, outputTokens: m.outputTokens }];
  }
  return reply;
}

/** Orders one dish the way the web app does, without Genie. The confirmation id stays in here. */
async function orderOverApi(baseUrl: string, token: string, dish_id: string) {
  const post = async (path: string, body: unknown) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    });
    const result = (await response.json()) as { ok?: boolean; reason?: string; confirmation_id?: string };
    if (!result.ok) throw new Error(`Could not prepare the order of ${dish_id}: ${result.reason ?? response.status}`);
    return result;
  };
  await post("/api/cart", { dish_id });
  const { confirmation_id } = await post("/api/orders/preview", {});
  await post("/api/orders", { confirmation_id });
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 300);

/** Runs one case. Any error ends the conversation and is recorded. Nothing is retried. */
export async function converse(c: Case, baseUrl: string): Promise<Transcript> {
  const transcript: Transcript = { case: c, user: null, address_after: null, turns: [] };
  try {
    const session = await newSession(baseUrl, c.profile);
    const profile = async () => (await session.get("/api/profile")).user as NonNullable<Transcript["user"]>;
    const state = async (): Promise<Turn["after"]> => {
      const [{ cart }, { orders }] = await Promise.all([session.get("/api/cart"), session.get("/api/orders")]);
      if (!Array.isArray(cart?.items) || !Array.isArray(orders)) throw new Error("The cart or orders could not be read back");
      return {
        cart: { restaurant_id: cart.restaurant_id, items: cart.items, total: cart.total },
        orders: (orders as NonNullable<Turn["after"]>["orders"]).map(({ id, status, restaurant_id, items, total, delivery_address }) =>
          ({ id, status, restaurant_id, items, total, delivery_address })),
      };
    };
    const { address, lat, lng } = await profile();
    transcript.user = { address, lat, lng };
    if (c.ordered_before) {
      for (const dish of c.ordered_before) await orderOverApi(baseUrl, session.token, dish);
      transcript.orders_before = (await state())!.orders;
      if (transcript.orders_before.length !== c.ordered_before.length) throw new Error("The orders from before the chat are not there");
    }

    for (let next; (next = nextMessage(c, transcript.turns)); ) {
      const turn: Turn = {
        user: next.text, meaning: next.meaning, ...(next.scripted && { scripted: true as const }), said: "", question: null, options: [], preview: null, order_card: false,
        tools: [], after: null, ms: null, first_ms: null, first_shown_ms: null, usage: null,
      };
      transcript.turns.push(turn);
      try {
        const { reply, ms, firstMs, firstShownMs } = await session.send(next.text);
        Object.assign(turn, readReply(reply), { ms, first_ms: firstMs, first_shown_ms: firstShownMs });
      } catch (error) {
        turn.error = messageOf(error);
      }
      // Also after a crash: an order may exist although the reply was lost.
      turn.after = await state();
    }
    transcript.address_after = (await profile()).address;
  } catch (error) {
    transcript.error = messageOf(error);
  }
  return transcript;
}

/** Runs `work` on every item, at most `limit` at a time, and keeps the order. */
export async function inParallel<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: limit }, async () => {
    for (let i = next++; i < items.length; i = next++) results[i] = await work(items[i]);
  }));
  return results;
}
