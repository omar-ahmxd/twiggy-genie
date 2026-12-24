import { readFileSync } from "node:fs";
import { createUIMessageStream, readUIMessageStream, simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect } from "vitest";
import { profileSchema } from "../src/auth/profile";
import { createAuth, type Auth } from "../src/auth/service";
import { createCommerce, type Commerce } from "../src/commerce/service";
import type { Db } from "../src/db/client";
import { ALLERGENS, orders } from "../src/db/schema";
import { chatRequestSchema } from "../src/genie/history";
import { textOf, type GenieData, type GenieMessage } from "../src/genie/messages";
import { runTurn, type Turn } from "../src/genie/run";
import { connectTools } from "../src/genie/toolbox";
import { NOTHING_READ, type Harm, type Reading, type Statement } from "../src/genie/reading";
import { handleMcp } from "../src/mcp/handler";
import { testDb } from "./helpers/db";

/*
 * Whole turns with a scripted model, against the real MCP handler and a private database per test file.
 * The script plays a careless or hostile model. What must hold is checked in the orders table and the cart.
 */

export type RawDish = { id: string; restaurant_id: string; name: string; veg_type: string; allergens: string[]; price: number; spice_level: number };
export const rawDishes: RawDish[] = JSON.parse(readFileSync("data/dishes.json", "utf8"));
export const rawRestaurants: { id: string; city: string; is_open: boolean; description: string }[] = JSON.parse(readFileSync("data/restaurants.json", "utf8"));

export const SECRET = "test-secret";
export let db: Db, commerce: Commerce;
let drop: () => Promise<void>, auth: Auth;
beforeAll(async () => {
  ({ db, drop } = await testDb());
  auth = createAuth(db);
  commerce = createCommerce({ db, confirmationSecret: SECRET });
});
afterAll(() => drop());

type StreamResult = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>;
type Chunk = StreamResult["stream"] extends ReadableStream<infer P> ? P : never;
export type Step = string | { tool: string; input: object }[] | Error;
const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined },
};

function chunksFor(step: Exclude<Step, Error>, n: number): Chunk[] {
  const body: Chunk[] = typeof step === "string"
    ? [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: step }, { type: "text-end", id: "t" }]
    : step.map((c, i) => ({ type: "tool-call", toolCallId: `call-${n}-${i}`, toolName: c.tool, input: JSON.stringify(c.input) }));
  return [...body, { type: "finish", finishReason: { unified: typeof step === "string" ? "stop" : "tool-calls", raw: undefined }, usage }];
}

export const offeredTools: string[] = []; // every tool that any model call in this file was given
export const prompts: string[] = [];
/** What the reader was given, one entry per call. */
export const readPrompts: string[] = [];

/** Shorthand for what the model reads: one dish and the wishes. Everything else is written as in the real reading. */
export type Reads = Omit<Partial<Reading>, "statements" | "harms"> & {
  /** What the model answers to its second question: which foods could harm somebody. */
  harms?: Partial<Harm>[];
  dish?: string | null; quantity?: number | null; replaces?: string | null; change?: Reading["items"][number]["change"];
  /** "+dairy" leaves out, "-dairy" takes back, "+veg", "total=300", "each=150", "minutes=30", "minimum=500", "spice=mild", "-limit", "-diet". */
  wish?: string; whose?: Statement["whose"]; statements?: Partial<Statement>[];
  /** What the model answers instead: rubbish, or an error. The second one is for the second attempt. */
  raw?: (string | Error | null)[]; // null: it answers as asked after all
};
export function readingOf({ dish = null, quantity = null, replaces = null, change, wish, whose = "user", statements = [], harms = [], raw, ...rest }: Reads, text: string): Reading {
  void raw;
  const statement = (s: Partial<Statement>): Statement => ({ quote: text, kind: "food", whose, direction: "states", value: "", allergens: [], ...s });
  const intent = rest.intent ?? "order";
  const wishes = (wish ?? "").split(" ").filter(Boolean).map((w) => {
    const [kind, value] = w.split("=");
    if (value) return statement({ kind: kind as "total", value });
    const direction = w[0] === "+" ? "states" as const : "takes_back" as const, what = w.slice(1);
    if (what === "limit") return statement({ kind: "total", direction });
    if (["veg", "jain", "vegan", "no_meat", "diet"].includes(what)) return statement({ kind: "diet", direction, value: what === "veg" ? "vegetarian" : what });
    return statement({ direction, value: what.replace("_", " "), allergens: ALLERGENS.filter((a) => a === what) });
  });
  return {
    ...NOTHING_READ, intent, items: dish !== null || quantity !== null || replaces !== null
      ? [{ change: change ?? (replaces ? (dish ? "swap" : "remove") : intent === "edit_cart" && quantity !== null ? "set" : "add"), dish, quantity, replaces }] : [],
    ...rest, statements: [...statements.map(statement), ...wishes],
    harms: harms.map((h) => ({ quote: text, food: "", allergens: [], eating: "yes", ...h })),
  };
}

/** A model that reads the message as `request` and then plays the steps, whatever the tools answer. */
function scripted(request: Reads, steps: Step[], text: string) {
  let reads = 0;
  let n = 0;
  return new MockLanguageModelV4({
    doGenerate: async (options) => {
      readPrompts.push(JSON.stringify(options.prompt));
      const answer = request.raw?.[Math.min(reads++, request.raw.length - 1)] ?? JSON.stringify(readingOf(request, text));
      if (answer instanceof Error) throw answer;
      return { content: [{ type: "text", text: answer }], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] };
    },
    doStream: async (options) => {
      offeredTools.push(...(options.tools ?? []).map((t) => t.name));
      prompts.push(JSON.stringify(options.prompt));
      const step = steps[n++] ?? "Okay.";
      if (step instanceof Error) throw step;
      return { stream: simulateReadableStream({ chunks: chunksFor(step, n) }) };
    },
  });
}

/** Every reply in this file is held against what really happened: a sentence may not claim more than the cart and the orders show. */
type Facts = { items: { dish_id: string; name: string; quantity: number }[]; orders: { cancelledAt: Date | null }[] };
function expectTrue(text: string, before: Facts, after: Facts) {
  const count = (f: Facts, id: string) => f.items.find((i) => i.dish_id === id)?.quantity ?? 0;
  const all = [...new Map([...before.items, ...after.items].map((i) => [i.dish_id, i])).values()];
  const more = all.filter((i) => count(after, i.dish_id) > count(before, i.dish_id)), less = all.filter((i) => count(after, i.dish_id) < count(before, i.dish_id));
  const same = more.length === 0 && less.length === 0;
  for (const s of text.split(/(?<=[.!?])\s+/)) {
    if (/\?$/.test(s) || /^If you choose/.test(s)) continue;
    const negated = /\b(not|no|nothing|never|nahi|cannot)\b|n['’]t\b/i.test(s);
    if (/left (it|them|that) out|did not (add|change)|add nahi kiya|cart nahi badla/i.test(s)) {
      expect(more, s).toEqual([]);
      if (/left (it|them|that) out/i.test(s)) expect(after.items.filter((i) => s.includes(i.name)), s).toEqual([]);
      if (/change the cart|cart nahi badla/i.test(s)) expect(same, s).toBe(true);
    }
    if (/\bin (your|the) cart\b/i.test(s) && !negated) expect(after.items, s).not.toEqual([]);
    if (/cart is (now )?empty|empty now|khaali hai/i.test(s)) expect(after.items, s).toEqual([]);
    if (negated) continue;
    const named = (list: typeof all) => { const mentioned = all.filter((i) => s.includes(i.name)); return mentioned.length === 0 || mentioned.some((i) => list.includes(i)); };
    if (/\b(added|swapped)\b|add kar di/i.test(s)) { expect(more, s).not.toEqual([]); expect(named(more), s).toBe(true); }
    if (/\b(removed|emptied|swapped|replaces)\b|hata diy|khaali kar diy/i.test(s)) { expect(less, s).not.toEqual([]); expect(named(less), s).toBe(true); }
    if (/\b(is|was|have) cancelled\b|cancel ho gaya/i.test(s)) expect(after.orders.some((o) => o.cancelledAt), s).toBe(true);
    if (/^(Done! Your order|Ho gaya! ₹.* order)/.test(s)) expect(after.orders.length, s).toBe(before.orders.length + 1);
    if (/\b(is|already) placed\b|lag (gaya|chuka)/i.test(s)) expect(after.orders, s).not.toEqual([]);
  }
}

export async function chat(profile: object, extra: Partial<Pick<Turn, "weather" | "now">> = {}) {
  const { token, user: created } = await auth.createEvalUser(profileSchema.parse(profile));
  let user = created;
  const messages: GenieMessage[] = [];
  const calls: { name: string; input: unknown }[] = [];
  const facts = async (): Promise<Facts> => ({ items: (await commerce.view_cart(user.id, {})).cart!.items, orders: await db.select().from(orders).where(eq(orders.userId, user.id)) });
  let id = 0;
  /** The user's message arrived, but its reply never did. `run`: the turn still happened on the server. */
  async function lost(text: string, request: Reads = {}, steps: Step[] = [], { run = false } = {}) {
    if (run) { await send(text, request, steps); messages.pop(); } else messages.push({ id: `u${id++}`, role: "user", parts: [{ type: "text", text }] });
  }
  async function send(text: string, request: Reads = {}, steps: Step[] = []) {
    messages.push({ id: `u${id++}`, role: "user", parts: [{ type: "text", text }] });
    const unanswered = messages.slice(messages.findLastIndex((m) => m.role === "assistant") + 1).map(textOf).join("\n");
    const model = scripted(request, steps, unanswered);
    const received = chatRequestSchema.parse(JSON.parse(JSON.stringify({ messages }))).messages; // what the route makes of the browser's copy
    const before = await facts();
    let failure: unknown;
    const stream = createUIMessageStream<GenieMessage>({
      execute: async ({ writer }) => {
        writer.write({ type: "start", messageId: `a${id++}` });
        const tools = await connectTools(token, (r) => handleMcp(r, { auth, commerce }), (data) => writer.write({ type: "data-trace", data }));
        await runTurn({ ...extra, secret: SECRET, user, messages: received, model, call: (name, input) => { calls.push({ name, input }); return tools.call(name, input); }, write: writer.write.bind(writer), pastOrders: await commerce.recentOrders(user.id, 10), usualOrders: () => commerce.recentOrders(user.id, 10, { cancelled: false }) });
      },
      onError: (error) => { failure = error; return "failed"; },
    });
    let reply!: GenieMessage;
    for await (const m of readUIMessageStream<GenieMessage>({ stream, onError: () => {} })) reply = m;
    if (failure) throw failure;
    messages.push(reply);
    expectTrue(textOf(reply), before, await facts());
    const data = <K extends keyof GenieData>(kind: K) =>
      (reply.parts.findLast((p) => p.type === `data-${kind}`) as unknown as { data: GenieData[K] } | undefined)?.data;
    return { text: textOf(reply), data, modelCalls: model.doGenerateCalls.length + model.doStreamCalls.length };
  }
  /** "Review and order" in the cart panel: the app adds a bill straight from the server to the chat. */
  async function panelBill() {
    const p = await commerce.preview_order(user.id, {});
    messages.push({ id: `u${id++}`, role: "user", parts: [{ type: "text", text: "Show me my order" }] });
    messages.push({ id: `a${id++}`, role: "assistant", parts: [{ type: "data-preview", data: {
      cart: p.cart!, delivery_address: p.delivery_address!, confirmation_id: p.confirmation_id!, expires_at: p.expires_at!, warnings: p.warnings!, second: false,
    } }] });
  }
  return {
    panelBill, send, lost, messages, calls, get user() { return user; },
    become: async (change: object) => { user = await auth.updateProfile(user.id, change); },
    cart: async () => (await commerce.view_cart(user.id, {})).cart!,
    orders: () => db.select().from(orders).where(eq(orders.userId, user.id)),
    fill: (dish_id: string, quantity = 1, max_total?: number) => commerce.add_to_cart(user.id, { dish_id, quantity, max_total }),
  };
}

export const add = (dish_id: string, extra: object = {}): Step => [{ tool: "add_to_cart", input: { dish_id, ...extra } }];
export const bengaluru = { diet: "veg", allergens: [], city: "Bengaluru" };
/** An open Bengaluru dish with this property. */
export const dishWhere = (test: (d: RawDish) => boolean) => rawDishes.find((d) => {
  const r = rawRestaurants.find((x) => x.id === d.restaurant_id)!;
  return r.city === "Bengaluru" && r.is_open && test(d);
})!;
/** Mysore Masala Dosa in Bengaluru: what search returns without a limit, and the one under ₹300. */
export let TOP: string;
export const DOSA = "D2114";
beforeAll(async () => {
  const { user } = await auth.createEvalUser(profileSchema.parse(bengaluru));
  const found = await commerce.search_restaurants(user.id, { query: "mysore masala dosa", limit: 20 });
  TOP = found.restaurants![0].matching_dishes[0].id;
});
/** An Idli at the restaurant of the dosa. */
export const idliBeside = async (c: { user: { id: string } }, forJain = false) => {
  const menu = await commerce.get_menu(c.user.id, { restaurant_id: rawDishes.find((d) => d.id === DOSA)!.restaurant_id });
  return menu.dishes!.find((d) => d.orderable && d.jain_friendly && (forJain || d.name.startsWith("Idli")) && d.id !== DOSA)!.id;
};
export const priceOf = (id: string) => rawDishes.find((d) => d.id === id)!.price;
export const spiceOf = (id: string) => rawDishes.find((d) => d.id === id)!.spice_level;
export const WANTS_DOSA: Reads = { dish: "mysore masala dosa" };
