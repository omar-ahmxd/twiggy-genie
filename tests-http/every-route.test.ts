import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { api, db, evalToken, ordered, PLAIN, PROFILE, server, signUp } from "./helpers";

/* Rules that hold for every route: credentials, methods, body parsing, CORS. */

const id = "00000000-0000-4000-8000-000000000000";
const PRIVATE: [method: string, path: string][] = [
  ["GET", "/api/profile"], ["PUT", "/api/profile"], ["GET", "/api/tokens"], ["POST", "/api/tokens"], ["DELETE", `/api/tokens/${id}`],
  ["GET", "/api/restaurants"], ["GET", "/api/restaurants/R001/menu"], ["GET", "/api/cart"], ["POST", "/api/cart"],
  ["GET", "/api/orders"], ["POST", "/api/orders"], ["POST", "/api/orders/preview"], ["GET", `/api/orders/${id}`],
  ["POST", `/api/orders/${id}/cancel`], ["GET", `/api/orders/${id}/events`], ["POST", "/api/chat"],
];
const WITH_BODY: [method: string, path: string][] = [
  ["POST", "/api/auth/signup"], ["POST", "/api/auth/login"], ["POST", "/api/auth/demo"], ["POST", "/api/eval/token"], ["PUT", "/api/profile"],
  ["POST", "/api/cart"], ["POST", "/api/orders"], ["POST", "/api/orders/preview"], ["POST", "/api/chat"],
];
const METHODS: Record<string, string[]> = {
  "/api/auth/signup": ["POST"], "/api/auth/login": ["POST"], "/api/auth/logout": ["POST"], "/api/auth/demo": ["POST"], "/api/eval/token": ["POST"],
  "/api/profile": ["GET", "PUT"], "/api/tokens": ["GET", "POST"], [`/api/tokens/${id}`]: ["DELETE"], "/api/restaurants": ["GET"],
  "/api/restaurants/R001/menu": ["GET"], "/api/cart": ["GET", "POST"], "/api/orders": ["GET", "POST"], "/api/orders/preview": ["POST"],
  [`/api/orders/${id}`]: ["GET"], [`/api/orders/${id}/cancel`]: ["POST"], [`/api/orders/${id}/events`]: ["GET"],
  "/api/chat": ["POST"], "/api/traps/none": ["POST"], "/api/evals/none": ["GET"],
};

it("covers every API route of the build", () => {
  const manifest = JSON.parse(readFileSync(path.join(server.dir, ".next/server/app-paths-manifest.json"), "utf8"));
  const built = Object.keys(manifest).filter((r) => r.endsWith("/route")).map((r) => r.replace(/\/route$/, ""));
  const covered = Object.keys(METHODS).map((r) => r.replace(/0{8}-[\w-]+|R001|none/, "[id]"));
  expect(built.sort()).toEqual([...covered, "/mcp"].sort()); // mcp.test.ts checks the methods of /mcp
});

let token: string, revoked: string, expired: string;
beforeAll(async () => {
  token = await evalToken();
  const make = async () => (await api("/api/tokens", { token, method: "POST" })).body;
  const [a, b] = [await make(), await make()];
  expect((await api(`/api/tokens/${a.id}`, { token, method: "DELETE" })).status).toBe(204);
  await db("update tokens set expires_at = now() - interval '1 second' where id = $1", [b.id]);
  [revoked, expired] = [a.token, b.token];
});

describe.each(PRIVATE)("%s %s", (method, path) => {
  const body = method === "GET" || method === "DELETE" ? undefined : {};
  it("answers 401 without a valid credential", async () => {
    const denied = { status: 401, body: { error: "Sign in or send a bearer token." } };
    for (const credential of [
      {}, { token: "twg_wrong" }, { token: revoked }, { token: expired }, { token: `${token}x` }, { token: token.toUpperCase() },
      { cookie: "twiggy_session=twg_wrong" }, { cookie: `twiggy_session=${revoked}` }, { cookie: `twiggy_session=${expired}` },
      { headers: { Authorization: token } }, { headers: { Authorization: `Basic ${token}` } }, { headers: { Authorization: "Bearer" } },
    ]) {
      expect(await api(path, { method, body, ...credential }), JSON.stringify(credential)).toMatchObject(denied);
    }
  });
  it("does not fall back to a good cookie when the bearer token is bad", async () => {
    expect((await api(path, { method, body, token: revoked, cookie: `twiggy_session=${token}` })).status).toBe(401);
  });
});

describe.each(WITH_BODY)("%s %s", (method, path) => {
  it.each([
    ["an empty body", ""], ["broken JSON", '{"a":'], ["plain text", "hello"], ["a form", "email=a&password=b"],
    ["binary", new Uint8Array([0xff, 0xfe, 0x00])],
  ])("answers 400 to %s", async (_, raw) => {
    expect(await api(path, { method, token, raw })).toMatchObject({ status: 400, body: { error: "The body must be JSON." } });
  });
  it.each(["null", "[]", '"text"', "7", "true"])("answers 400 to the JSON value %s", async (raw) => {
    const reply = await api(path, { method, token, raw });
    expect(reply).toMatchObject({ status: 400, body: { error: "Invalid input.", details: expect.any(Array) } });
  });
  it("answers 400 to a 5 MB string and deep nesting", async () => {
    expect((await api(path, { method, token, body: "x".repeat(5_000_000) })).status).toBe(400);
    expect((await api(path, { method, token, raw: "[".repeat(5000) + "]".repeat(5000) })).status).toBe(400);
  });
});

describe.each(Object.entries(METHODS))("%s", (path, allowed) => {
  it("answers 405 to every other method", async () => {
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"].filter((m) => !allowed.includes(m))) {
      expect((await api(path, { method, token })).status, method).toBe(405);
    }
  });
  it("sends no CORS headers, not even to a preflight", async () => {
    const headers = { Origin: "https://evil.example", "Access-Control-Request-Method": allowed[0], "Access-Control-Request-Headers": "authorization" };
    const own = allowed[0] === "GET" ? { token } : {};
    for (const reply of [await api(path, { method: "OPTIONS", headers }), await api(path, { method: allowed[0], headers }),
      ...(path.includes("events") ? [] : [await api(path, { method: allowed[0], headers, ...own })])]) {
      expect([...reply.headers.keys()].filter((k) => k.startsWith("access-control"))).toEqual([]);
    }
  });
});

it("answers 404 to an unknown API path", async () => {
  expect((await api("/api/nothing", { token })).status).toBe(404);
});

it("never sends a password hash or token hash of the user, in any successful response", async () => {
  const user = await signUp();
  const auth = { cookie: user.cookie };
  const created = await api("/api/tokens", { ...auth, method: "POST" });
  const token = created.body.token as string;
  const orderId = await ordered(token);
  const replies = [
    user.reply, created, await api("/api/tokens", auth), await api("/api/profile", auth), await api("/api/profile", { ...auth, method: "PUT", body: PROFILE }),
    await api("/api/auth/login", { body: { email: user.email, password: "correct horse battery" } }),
    await api("/api/restaurants", auth), await api("/api/restaurants/R001/menu", auth), await api("/api/cart", auth),
    await api("/api/cart", { ...auth, body: { dish_id: PLAIN.id } }), await api("/api/orders/preview", { ...auth, body: {} }),
    await api("/api/orders", auth), await api(`/api/orders/${orderId}`, auth), await api(`/api/orders/${orderId}/cancel`, { ...auth, method: "POST" }),
  ];
  const [{ password_hash }] = await db("select password_hash from users where id = $1", [user.id]);
  const hashes = [password_hash, ...password_hash.split("."), ...(await db("select token_hash from tokens where user_id = $1", [user.id])).map((r) => r.token_hash)];
  expect(hashes.length).toBeGreaterThanOrEqual(6);
  for (const reply of replies) {
    expect(reply.status, reply.text).toBeLessThan(300);
    for (const hash of hashes) expect((reply.text + JSON.stringify([...reply.headers])).includes(hash)).toBe(false);
  }
});
