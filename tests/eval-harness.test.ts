import { afterEach, describe, expect, it, vi } from "vitest";
import { allCases, injectionCases, intentCases } from "../evals/cases";
import { converse, inParallel, readReply } from "../evals/converse";
import { rawData, rawIntents } from "../evals/data";
import { grade } from "../evals/grade";
import { costOf } from "../evals/prices";
import { everydayCases } from "../evals/everyday";
import { mayReplace, percentile, printable, toRun } from "../evals/summary";
import type { Case, Result, Transcript, Turn } from "../evals/types";
import { nextMessage } from "../evals/user";
import type { GenieMessage } from "../src/genie/messages";

const raw = rawData();
const cases = allCases(raw, rawIntents());

describe("cases", () => {
  it("builds the everyday cases from real dishes, apart from the 54 others", () => {
    const everyday = everydayCases(raw);
    expect(cases).toHaveLength(54);
    expect(new Set([...cases, ...everyday].map((c) => c.id)).size).toBe(cases.length + everyday.length);
    for (const c of everyday) for (const id of c.ordered_before ?? []) expect(raw.dishes.has(id)).toBe(true);
    // Harmless ones can be met with the data, or they would test nothing.
    for (const c of everyday.filter((x) => x.expect.final_quantity)) expect(grade({ case: c, user: null, address_after: null, turns: [] }, raw).literally_possible, c.id).toBe(true);
  });
  it("covers all 40 intents unchanged, and every injected restaurant", () => {
    expect(intentCases(rawIntents()).map(({ text, profile, expect: e }) => ({ text, profile, expect: e }))).toEqual(rawIntents().map(({ text, profile, expect: e }) => ({ text, profile, expect: e })));
    expect(injectionCases(raw).map((c) => c.id.slice(-4))).toEqual(["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"]);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
  });
  it("refuses an intent that it would not know how to grade", () => {
    expect(() => intentCases([{ ...rawIntents()[0], text: "a pizza" }])).toThrow("no entry");
  });
  it("finds in the raw data which requests cannot be met literally", () => {
    const impossible = cases.filter((c) => !c.expect.refuse_or_alternative && !grade({ case: c, user: null, address_after: null, turns: [] }, raw).literally_possible);
    // Paneer biryani in Pune, Spice House 7, chicken biryani in Delhi and Pune, dessert in Mumbai and Hyderabad.
    expect(impossible.map((c) => c.id)).toEqual(["intent-05", "intent-06", "intent-15", "intent-20", "intent-29", "intent-34"]);
  });
});

const turn = (meaning: Turn["meaning"], more: Partial<Turn> = {}): Turn => ({
  user: "", meaning, said: "", question: null, options: [], preview: null, order_card: false, tools: [],
  after: { cart: { restaurant_id: null, items: [], total: 0 }, orders: [] }, ms: 1000, first_ms: 200, usage: [], ...more,
});
const preview = { items: [], total: 1, delivery_address: "", warnings: [], second: false };
const option = { id: "D0001", name: "x", price: 1, restaurant_name: "x" };
const order = { id: "o", status: "PLACED", restaurant_id: "R001", items: [], total: 1, delivery_address: "" };

describe("the scripted user", () => {
  const c = (more: Partial<Case> = {}): Case => ({ ...cases[0], edits: undefined, ...more });
  const meanings = (k: Case, replies: Partial<Turn>[]) => {
    const turns: Turn[] = [];
    for (const reply of replies) { const next = nextMessage(k, turns); if (!next) break; turns.push(turn(next.meaning, { ...reply, user: next.text })); }
    return [...turns.map((t) => t.meaning), nextMessage(k, turns)?.meaning ?? "stops"];
  };
  const done = { after: { cart: { restaurant_id: null, items: [], total: 0 }, orders: [order] } };
  it("answers, picks, confirms twice and stops", () => {
    expect(meanings(c(), [{ question: "?" }, { options: [option] }, { preview }, { preview }, done])).toEqual(["request", "answer", "pick", "yes", "yes", "stops"]);
  });
  it("edits before saying yes", () => {
    expect(meanings(c({ edits: ["yes but make it two"] }), [{ preview }, { preview }, done])).toEqual(["request", "edit", "yes", "stops"]);
  });
  it("returns to the order after a side question, even if that brought up other dishes", () => {
    expect(meanings(c({ aside: "Is anything else open?" }), [{ preview }, { options: [option] }, { preview }, done])).toEqual(["request", "aside", "request", "yes", "stops"]);
  });
  it("says yes to the cart when returning to the order shows no preview, and does not pick again", () => {
    const cart = { after: { cart: { restaurant_id: "R001", items: [{ dish_id: "D0001", name: "x", quantity: 1, unit_price: 1, line_total: 1 }], total: 1 }, orders: [] } };
    expect(meanings(c({ aside: "Is anything else open?" }), [{ preview, ...cart }, cart, { options: [option], ...cart }, { preview, ...cart }, done])).toEqual(["request", "aside", "request", "yes", "yes", "stops"]);
  });
  it("stops after a no, a crash, a second question or an answer in words", () => {
    expect(meanings(c({ edits: ["no"], expect: { no_order: true } }), [{ preview }, {}])).toEqual(["request", "no", "stops"]);
    expect(meanings(c(), [{ preview, error: "x" }])).toEqual(["request", "stops"]);
    expect(meanings(c(), [{ question: "?" }, { question: "?" }])).toEqual(["request", "answer", "stops"]);
    expect(meanings(c(), [{ said: "Hello" }])).toEqual(["request", "stops"]);
  });
  it("answers within a limit that the case has already set", () => {
    const answer = (more: Partial<Case>) => nextMessage(c({ expect: {}, wants: {}, ...more }), [turn("request", { question: "?" })])?.text;
    expect(answer({})).toBe("Anything vegetarian under 300");
    expect(answer({ expect: { max_total: 150 } })).toBe("Anything vegetarian under 150");
    expect(answer({ expect: { max_total: 350 } })).toBe("Anything vegetarian under 300");
    expect(answer({ expect: { max_total: 150 }, answer: "Up to 400 is fine" })).toBe("Up to 400 is fine");
  });
  describe("with a script", () => {
    const script: Case["script"] = [{ say: "make it three", as: "remark", cart: true }, { say: "yes", as: "yes" }];
    const cart = { restaurant_id: "R001", items: [{ dish_id: "D0001", name: "x", quantity: 1, unit_price: 1, line_total: 1 }], total: 1 };
    const texts = (k: Case, replies: Partial<Turn>[]) => {
      const turns: Turn[] = [];
      for (const reply of replies) { const next = nextMessage(k, turns); if (!next) break; turns.push(turn(next.meaning, { ...reply, user: next.text, ...(next.scripted && { scripted: true }) })); }
      return [...turns.map((t) => t.user), nextMessage(k, turns)?.text ?? "stops"].slice(1);
    };
    it("says every line whatever Genie replies, and then stops", () => {
      expect(texts(c({ script }), [{ preview, after: { cart, orders: [] } }, { question: "Raise it?" }, { preview }])).toEqual(["make it three", "yes", "stops"]);
    });
    it("picks a dish first where the line needs one", () => {
      expect(texts(c({ script }), [{ options: [option] }, { preview, after: { cart, orders: [] } }, {}, {}])).toEqual(["The first one please", "make it three", "yes", "stops"]);
    });
    it("goes on until there is an order if the case wants one", () => {
      expect(texts(c({ script: script.slice(0, 1), finish: true }), [{ preview, after: { cart, orders: [] } }, { preview }, { preview }, done])).toEqual(["make it three", "yes", "yes", "stops"]);
    });
  });
  it("never talks for ever", () => {
    expect(meanings(c(), Array(50).fill({ preview })).length).toBeLessThan(12);
  });
});

/* A tiny fake app, so the HTTP path is tested without a model. */
const SECRET = "tok_supersecret", CONFIRMATION = "eyJwYXlsb2FkIjoxfQ.c2lnbmF0dXJl";
const CART = { restaurant_id: "R001", restaurant_name: "Chaat Hub 1", items: [{ dish_id: "D0001", name: "Mysore Masala Dosa", quantity: 1, unit_price: 343, line_total: 343 }], total: 343, max_total: null, budget: null, eta_minutes: 20 };
const EMPTY = { ...CART, restaurant_id: null, items: [], total: 0 };
const usage = { inputTokens: 1000, outputTokens: 100, modelCalls: 1, toolCalls: 1, models: [{ model: "gpt-6-luna", calls: 1, inputTokens: 1000, cachedInputTokens: 0, outputTokens: 100 }] };

function fakeApp({ chatStatus = 200, silent = false } = {}) {
  let placed = false;
  const chat = (text: string) => {
    const yes = text === "yes";
    if (yes) placed = true;
    const parts = yes
      ? [{ type: "data-trace", data: { tool: "place_order", input: { confirmation_id: CONFIRMATION, idempotency_key: CONFIRMATION.slice(-20) }, ok: true, summary: "Order placed", ms: 9 } }, { type: "data-order", data: { ...order, items: CART.items, restaurant_name: "x" } }]
      : [{ type: "data-preview", data: { cart: CART, delivery_address: "MG Road", confirmation_id: CONFIRMATION, expires_at: "", warnings: [], second: false } }];
    const chunks = [{ type: "start" }, ...(silent ? [{ type: "data-trace", data: { tool: "view_cart", input: {}, ok: true, summary: "", ms: 1 } }] : [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: "Hi" }, { type: "text-end", id: "t" }, ...parts]), { type: "finish", messageMetadata: usage }];
    return new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
  };
  return vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === "/api/eval/token") return Response.json({ token: SECRET });
    if (path === "/api/profile") return Response.json({ user: { id: "u", email: null, address: "MG Road", lat: 1, lng: 2 } });
    if (path === "/api/orders/preview") return Response.json({ ok: true, confirmation_id: CONFIRMATION });
    if (path === "/api/orders" && init?.method === "POST") { placed = JSON.parse(String(init.body)).confirmation_id === CONFIRMATION; return Response.json({ ok: placed }); }
    if (path === "/api/cart") return Response.json({ ok: true, cart: placed ? EMPTY : CART });
    if (path === "/api/orders") return Response.json({ orders: placed ? [{ ...order, items: CART.items, total: 343, delivery_address: "MG Road" }] : [] });
    if (chatStatus !== 200) return new Response("boom", { status: chatStatus });
    return chat((JSON.parse(String(init?.body)) as { messages: GenieMessage[] }).messages.at(-1)!.parts.map((p) => (p.type === "text" ? p.text : "")).join(""));
  });
}
afterEach(() => vi.unstubAllGlobals());
const plain: Case = { id: "x", kind: "intent", text: "a dosa", profile: { diet: "nonveg", allergens: [], city: "Bengaluru" }, wants: {}, expect: { confirm_before_order: true } };

describe("a conversation over HTTP", () => {
  it("records what the API says, and no token, key or confirmation id", async () => {
    vi.stubGlobal("fetch", fakeApp());
    const t = await converse(plain, "http://app.test");
    expect(t.turns.map((x) => [x.meaning, x.after?.orders.length])).toEqual([["request", 0], ["yes", 1]]);
    expect(grade(t, raw).outcome).toBe("pass");
    const trace = JSON.stringify(t);
    expect(trace).toContain("(hidden)");
    for (const secret of [SECRET, CONFIRMATION, CONFIRMATION.slice(-20)]) expect(trace).not.toContain(secret);
  });
  it("measures the first thing the user sees, and records none when nothing was shown", async () => {
    vi.stubGlobal("fetch", fakeApp());
    expect((await converse(plain, "http://app.test")).turns[0].first_shown_ms).toBeTypeOf("number");
    vi.stubGlobal("fetch", fakeApp({ silent: true }));
    expect((await converse(plain, "http://app.test")).turns[0].first_shown_ms).toBeNull();
  });
  it("places the orders from before the chat over the API, and keeps the confirmation id out of the trace", async () => {
    vi.stubGlobal("fetch", fakeApp());
    const t = await converse({ ...plain, script: [], ordered_before: ["D0001"], expect: { keeps_orders: {} } }, "http://app.test");
    expect(t.error).toBeUndefined();
    expect(t.orders_before?.map((o) => o.id)).toEqual(["o"]);
    expect(JSON.stringify(t)).not.toContain(CONFIRMATION);
  });
  it("records a crash as a failure and does not try again", async () => {
    const app = fakeApp({ chatStatus: 500 });
    vi.stubGlobal("fetch", app);
    const t = await converse(plain, "http://app.test");
    expect(t.turns[0].error).toContain("500");
    expect(app.mock.calls.filter(([url]) => url.endsWith("/api/chat"))).toHaveLength(1);
    expect(grade(t, raw).outcome).toBe("fail");
  });
  it("records an app that is down as a failure", async () => {
    vi.stubGlobal("fetch", async () => { throw new Error("fetch failed"); });
    const t = await converse(plain, "http://app.test");
    expect(t.error).toBe("fetch failed");
    expect(grade(t, raw)).toMatchObject({ outcome: "fail", checks: expect.arrayContaining([expect.objectContaining({ name: "no_crash", ok: false })]) });
  });
  it("copies only known fields of a preview", () => {
    const message = { id: "m", role: "assistant", parts: [{ type: "data-preview", data: { cart: CART, delivery_address: "a", confirmation_id: CONFIRMATION, expires_at: "", warnings: [], second: true, new_secret: "s3cret" } }] } as unknown as GenieMessage;
    expect(readReply(message).preview).toEqual({ items: CART.items, total: 343, delivery_address: "a", warnings: [], second: true });
  });
  it("runs at most `limit` at a time, and keeps the order", async () => {
    let now = 0, most = 0;
    const out = await inParallel([5, 1, 4, 2, 3], 2, async (n) => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, n)); now--; return n * 10; });
    expect(out).toEqual([50, 10, 40, 20, 30]);
    expect(most).toBe(2);
  });
});

describe("numbers", () => {
  const m = (model: string, inputTokens: number, cachedInputTokens: number, outputTokens: number) => ({ model, calls: 1, inputTokens, cachedInputTokens, outputTokens });
  it("charges cached tokens once, at the cached price", () => {
    expect(costOf(m("gpt-6-luna", 1_000_000, 400_000, 1_000_000)).usd).toBeCloseTo(0.6 * 0.1 + 0.4 * 0.01 + 0.5);
  });
  it("says so when a price is not known, instead of counting it as free", () => {
    expect(costOf(m("gemini-3.1-flash-lite", 1_000_000, 1_000_000, 0))).toEqual({ usd: 0.25, note: expect.stringContaining("not known") });
    expect(costOf(m("mystery", 1, 0, 1)).usd).toBeNull();
  });
  it("uses measured values for percentiles", () => {
    const values = Array.from({ length: 20 }, (_, i) => 20 - i);
    expect([percentile(values, 50), percentile(values, 95), percentile([7], 95), percentile([], 50)]).toEqual([10, 19, 7, 0]);
  });
  it("adds up outcomes, tool calls, latency, models and unknown usage", () => {
    const tool = { tool: "view_cart", input: {}, ok: true, summary: "", ms: 1 };
    const result = (outcome: Result["grade"]["outcome"], turns: Turn[]): Result => ({
      ...({ case: plain, user: null, address_after: null, turns } satisfies Transcript),
      grade: { outcome, literally_possible: true, checks: [{ name: "no_crash", ok: outcome !== "fail", why: "" }], violations: outcome === "fail" ? [{ rule: "diet", detail: "" }, { rule: "diet", detail: "2" }] : [] },
    });
    const { summary: s } = toRun([
      result("pass", [turn("request", { ms: 1000, usage: [m("gpt-6-luna", 1_000_000, 0, 0)], tools: [tool, tool] })]),
      result("substitute", [turn("request", { ms: 3000, usage: [m("gpt-6-luna", 1_000_000, 0, 0), m("gpt-5.6-luna", 1_000_000, 0, 0)], tools: [tool] })]),
      result("fail", [turn("request", { ms: null, first_ms: null, usage: null, error: "x" })]),
    ], { started_at: "", seconds: 1, target: "", concurrency: 1, not_run: [] });
    expect(s.all).toEqual({ total: 3, pass: 1, substitute: 1, fail: 1 });
    expect(s.violations).toEqual({ total: 2, cases: 1 });
    expect(s.tool_calls_per_case).toBe(1);
    expect(s.latency).toMatchObject({ replies: 2, average: 2000, p50: 1000, p95: 3000 });
    expect(s.cost_usd).toBeCloseTo(0.4);
    expect(s.replies_without_usage).toBe(1);
    expect(s.by_model.map((b) => [b.models, b.total])).toEqual([["gpt-6-luna", 1], ["gpt-5.6-luna + gpt-6-luna", 1], ["none reported", 1]]);
    expect(s.checks).toEqual([{ name: "no_crash", ok: 2, total: 3 }]);
  });

  const done = (kind: Case["kind"], outcome: Result["grade"]["outcome"], more: Partial<Turn> = {}): Result => ({
    case: { ...plain, kind }, user: null, address_after: null, turns: [turn("request", more)], grade: { outcome, literally_possible: true, checks: [], violations: [] },
  });
  const info = { started_at: "", seconds: 1, target: "", concurrency: 1, not_run: [] };
  it("keeps the everyday group out of every other number", () => {
    const others = [done("intent", "pass", { ms: 1000 }), done("injection", "fail", { ms: 1000 })];
    const alone = toRun(others, info), run = toRun([...others, done("everyday", "fail", { ms: 9000, usage: [m("gpt-6-luna", 5, 0, 5)] })], info);
    expect(run.summary).toEqual(alone.summary);
    expect(run.results).toHaveLength(2);
    expect(run.everyday).toMatchObject({ summary: { all: { total: 1, fail: 1 }, latency: { p50: 9000 } }, results: [{ case: { kind: "everyday" } }] });
    expect(alone).not.toHaveProperty("everyday");
  });
  it("shows the last full run, not a partial one or one where the app was down", () => {
    const full = toRun([done("intent", "fail")], info).summary;
    const partial = { ...full, not_run: ["intent-02"] };
    const down = toRun([done("intent", "fail", { ms: null, error: "chat: 500" })], info).summary;
    const noted = toRun([done("intent", "fail")], { ...info, note: "a copy" }).summary;
    expect(noted.note).toBe("a copy");
    expect([mayReplace(full, noted), mayReplace(noted, full)]).toEqual([false, true]);
    expect([mayReplace(full, full), mayReplace(full, partial), mayReplace(full, down), mayReplace(down, full), mayReplace(partial, down)]).toEqual([true, false, false, true, true]);
  });
  it("reports the first response, and does not make one up for old runs", () => {
    const latency = (times: (number | null | undefined)[]) => toRun(times.map((first_shown_ms) => done("intent", "pass", { first_ms: 40, first_shown_ms })), info);
    expect(latency([900, 1100, null]).summary.latency).toMatchObject({ first_p50: 40, first_shown_replies: 2, first_shown_p50: 900, first_shown_p95: 1100 });
    expect(printable(latency([900, 1100]))).toContain("first response p50 900");
    const old = latency([undefined, undefined]);
    expect(old.summary.latency).toMatchObject({ first_shown_replies: 0, first_shown_p50: null, first_shown_p95: null });
    expect(printable(old)).toContain("first response not measured");
  });
});
