import { MockLanguageModelV4 } from "ai/test";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../src/app/api/chat/route";
import { profileSchema } from "../src/auth/profile";
import { createAuth } from "../src/auth/service";
import { createCommerce } from "../src/commerce/service";
import { RATE_LIMITS } from "../src/config";
import type { Db } from "../src/db/client";
import { rateLimits } from "../src/db/schema";
import { NOTHING_READ, type Reading } from "../src/genie/reading";
import { createLimiter } from "../src/http/limiter";
import { testDb } from "./helpers/db";

/* The real route handler, limiter, tools and database. Only the model is a script. */

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } };
const makeItTwo: Reading = { ...NOTHING_READ, intent: "edit_cart", items: [{ change: "set", dish: null, quantity: 2, replaces: null }] };
const model = new MockLanguageModelV4({
  doGenerate: async () => ({ content: [{ type: "text", text: JSON.stringify(makeItTwo) }], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] }),
});
vi.mock("../src/genie/model", async (original) => ({ ...(await original<object>()), genieModel: () => model }));
vi.mock("../src/weather/weather", async (original) => ({ ...(await original<object>()), currentWeather: async () => null })); // no network
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }) }));

const store = globalThis as { twiggyServices?: unknown };
let db: Db, drop: () => Promise<void>, token: string, userId: string, services: ReturnType<typeof build>;
const build = () => ({ db, auth: createAuth(db), commerce: createCommerce({ db, confirmationSecret: "s" }), limiter: createLimiter(db, "s") });

beforeAll(async () => { ({ db, drop } = await testDb()); });
afterAll(async () => { delete store.twiggyServices; await drop(); });
beforeEach(async () => {
  vi.stubEnv("CONFIRMATION_SECRET", "s");
  await db.delete(rateLimits);
  store.twiggyServices = services = build();
  const created = await services.auth.createEvalUser(profileSchema.parse({ diet: "veg", allergens: [], city: "Bengaluru" }));
  [token, userId] = [created.token, created.user.id];
  await services.commerce.add_to_cart(userId, { dish_id: "D2114" });
  model.doGenerateCalls.length = 0;
});
afterEach(() => { vi.restoreAllMocks(); });

const send = (text: string) => POST(new Request("http://test/api/chat", {
  method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  body: JSON.stringify({ messages: [{ id: "1", role: "user", parts: [{ type: "text", text }] }] }),
}), { params: Promise.resolve({}) } as never);
const quantity = async () => (await services.commerce.view_cart(userId, {})).cart!.items[0].quantity;
const modelCalls = () => model.doGenerateCalls.length + model.doStreamCalls.length;

async function expectRefusal(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(0);
  expect((await response.json()).error).toMatch(/try again/i);
  expect(modelCalls()).toBe(0);
  expect(await quantity()).toBe(1);
}

describe("the chat route", () => {
  it("streams a normal message, which changes the cart", async () => {
    const response = await send("make it two");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(await response.text()).toContain("data-preview");
    expect(modelCalls()).toBe(1);
    expect(await quantity()).toBe(2);
  });
  it("refuses a message above the limit without a model call or a cart change", async () => {
    await (await send("make it two")).text();
    await services.commerce.add_to_cart(userId, { dish_id: "D2114", quantity: 1, mode: "set" });
    model.doGenerateCalls.length = 0;
    await db.update(rateLimits).set({ count: RATE_LIMITS.chatUser.max });
    await expectRefusal(await send("make it two"), 429);
  });
  it("refuses when the limiter itself fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(services.limiter, "hit").mockRejectedValue(new Error("no database"));
    await expectRefusal(await send("make it two"), 503);
  });
  it.each([["", 400], ["x".repeat(2001), 400]])("does not count an invalid message", async (text, status) => {
    expect((await send(text)).status).toBe(status);
    expect(await db.select().from(rateLimits)).toEqual([]);
    // A valid one is counted, so the table above was empty for a reason.
    await (await send("make it two")).text();
    expect(await db.select().from(rateLimits)).not.toEqual([]);
  });
});
