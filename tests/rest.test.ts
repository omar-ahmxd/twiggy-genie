import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET as getMenu } from "../src/app/api/restaurants/[id]/menu/route";
import { GET as searchRestaurants } from "../src/app/api/restaurants/route";
import { GET as getCart, POST as postCart } from "../src/app/api/cart/route";
import { POST as postOrder } from "../src/app/api/orders/route";
import { POST as postPreview } from "../src/app/api/orders/preview/route";
import { POST as evalToken } from "../src/app/api/eval/token/route";
import { PUT as putProfile } from "../src/app/api/profile/route";
import { POST as signup } from "../src/app/api/auth/signup/route";
import { createAuth, type Auth } from "../src/auth/service";
import { createCommerce } from "../src/commerce/service";
import { testDb } from "./helpers/db";

/* The real route handlers on a real database. Only Next's cookie store is replaced. */

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }) }));

const store = globalThis as { twiggyServices?: unknown };
let drop: () => Promise<void>, auth: Auth;
beforeAll(async () => {
  const test = await testDb();
  drop = test.drop;
  auth = createAuth(test.db);
  store.twiggyServices = { auth, commerce: createCommerce({ db: test.db, confirmationSecret: "s" }) };
});
afterAll(async () => { delete store.twiggyServices; await drop(); });

const request = (method: string, body?: unknown, token = "", url = "http://test/") => new Request(url, {
  method, headers: { authorization: `Bearer ${token}` }, ...(body !== undefined && { body: JSON.stringify(body) }),
});
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const profile = { diet: "veg", city: "Pune", allergens: ["peanut"], budget: 500 };
const newToken = async () => (await (await evalToken(request("POST", profile))).json()).token as string;

describe("profile routes", () => {
  it("answer 400 and name a misspelled key", async () => {
    const misspelled = { diet: "veg", city: "Pune", alergens: ["peanut"] };
    for (const response of [
      await evalToken(request("POST", misspelled)),
      await signup(request("POST", { ...misspelled, allergens: [], email: "typo@example.com", password: "password1" })),
      await putProfile(request("PUT", misspelled, await newToken()), undefined),
    ]) {
      expect(response.status).toBe(400);
      expect((await response.json()).details).toContainEqual({ field: "alergens", message: expect.stringContaining("alergens") });
    }
  });
  it("make a new account say whether there are allergies", async () => {
    const account = { diet: "veg", city: "Pune", email: "a@example.com", password: "password1" };
    const missing = await signup(request("POST", account));
    expect(missing.status).toBe(400);
    expect(await missing.text()).toContain("allergens");
    const created = await signup(request("POST", { ...account, allergies: ["nuts"] }));
    expect(created.status).toBe(201);
    expect((await created.json()).user.allergens).toEqual(["peanut", "tree_nut"]);
  });
  it("keep allergens and budget when only the address is sent", async () => {
    const response = await putProfile(request("PUT", { address: "5 New Road" }, await newToken()), undefined);
    expect(response.status).toBe(200);
    expect((await response.json()).user).toMatchObject({ address: "5 New Road", allergens: ["peanut"], budget: 500 });
  });
});

describe("optional inputs", () => {
  it("may be null, and max_total may be 0, as over MCP", async () => {
    const token = await newToken();
    const added = await postCart(request("POST", { dish_id: "D0001", quantity: null, mode: null, max_total: null }, token), undefined);
    expect(added.status).toBe(200);
    const seen = await postPreview(request("POST", { max_total: 0 }, token), undefined);
    expect(await seen.clone().json()).toMatchObject({ ok: true, cart: { max_total: null, items: [{ quantity: 1 }] } });
    const { confirmation_id } = await seen.json();
    expect((await postOrder(request("POST", { confirmation_id, idempotency_key: null }, token), undefined)).status).toBe(200);
    expect((await postCart(request("POST", { dish_id: null }, token), undefined)).status).toBe(400);
  });
});

it("search takes every number and the sort order from the address", async () => {
  const token = await newToken();
  const rest = { max_price: 900, min_rating: 1, max_eta_minutes: 500, min_spice: 0, max_spice: 5, limit: 1 };
  const get = async (q: Record<string, unknown>) => (await searchRestaurants(request("GET", undefined, token, `http://test/?${new URLSearchParams(Object.entries(q).map(([k, v]) => [k, String(v)]))}`), undefined));
  expect((await get(rest)).status).toBe(200);
  const response = await get({ ...rest, min_price: 300, sort: "price_low_to_high" });
  expect(response.status).toBe(200);
  const prices = (await response.json()).restaurants[0].matching_dishes.map((d: { price: number }) => d.price);
  expect(Math.min(...prices)).toBeGreaterThanOrEqual(300);
  expect(prices).toEqual([...prices].sort((a: number, b: number) => a - b));
});

describe("errors", () => {
  it("rejects a NUL character and a huge limit with 400", async () => {
    const token = await newToken();
    for (const response of [
      await postCart(request("POST", { dish_id: "D0001", max_total: 3_000_000_000 }, token), undefined),
      await postCart(request("POST", { dish_id: "\0" }, token), undefined),
      await searchRestaurants(request("GET", undefined, token, "http://test/?query=%00"), undefined),
      await getMenu(request("GET", undefined, token), params("\0")),
      await putProfile(request("PUT", { address: "a\0" }, token), undefined),
    ]) expect(response.status).toBe(400);
  });
  it("logs an unexpected error and answers with a generic 500", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const token = await newToken();
    const saved = store.twiggyServices as { commerce: object };
    const failing = async () => { throw Object.assign(new Error("Failed query: select secret"), { query: "select secret from users", code: "57014" }); };
    store.twiggyServices = { auth: { ...auth, createEvalUser: failing }, commerce: { ...saved.commerce, view_cart: failing } };
    try {
      for (const response of [await getCart(request("GET", undefined, token), undefined), await evalToken(request("POST", profile))]) {
        expect(response.status).toBe(500);
        expect(await response.text()).not.toMatch(/select|query/i);
      }
      const text = JSON.stringify(log.mock.calls);
      expect(text.match(/57014.{1,20}select users/g)).toHaveLength(2);
      expect(text).not.toContain("secret");
    } finally {
      store.twiggyServices = saved;
      log.mockRestore();
    }
  });
});
