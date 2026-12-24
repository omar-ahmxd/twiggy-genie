import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, db, evalToken, newEmail, PASSWORD, PROFILE, says, server, signUp, type Reply } from "./helpers";
import { startServer, type Running } from "./server";

/*
 * The real limits. Counts and times are moved in the database instead of sending thousands of requests or waiting.
 * `vercel` reads the caller's address as on Vercel. `plain` is any other host. Its multiplier is 0.1.
 * The numbers are written here by hand, so a change in src/config.ts must be made on purpose.
 */

type Server = Awaited<ReturnType<typeof startServer>>;
let vercel: Server, plain: Server;
beforeAll(async () => {
  vercel = await startServer(server.dir, { VERCEL: "1", RATE_LIMIT_MULTIPLIER: "lots" }); // a typing error must not remove the limits
  plain = await startServer(server.dir, { RATE_LIMIT_MULTIPLIER: "0.1" });
});
afterAll(async () => { await vercel?.stop(); await plain?.stop(); });

let lastIp = 0;
const newIp = () => `203.0.${113 + Math.floor(++lastIp / 250)}.${(lastIp % 250) + 1}`;
const from = (ip: string) => ({ "X-Forwarded-For": ip });

type Caller = { ip: string; email: string; token: string };
const newCaller = async (): Promise<Caller> => ({ ip: newIp(), email: newEmail(), token: await evalTokenFrom(newIp()) });
const evalTokenFrom = async (ip: string) => (await api("/api/eval/token", { on: vercel, headers: from(ip), body: PROFILE })).body.token as string;

const signup = (ip: string, on: Running = vercel) => api("/api/auth/signup", { on, headers: from(ip), body: { ...PROFILE, email: newEmail(), password: PASSWORD } });
const demo = (ip: string, on: Running = vercel, headers: object = {}) => api("/api/auth/demo", { on, headers: { ...from(ip), ...headers }, body: PROFILE });
const login = (ip: string, email: string) => api("/api/auth/login", { on: vercel, headers: from(ip), body: { email, password: "a wrong password" } });
const talk = (ip: string, token: string) => api("/api/chat", { on: vercel, token, headers: from(ip), body: { messages: [says("hello")] } });

const keys = async (name: string, on: Running = vercel): Promise<string[]> => (await db("select key from rate_limits where key like $1", [`${name}:%`], on)).map((r) => r.key);
const setCount = (key: string, count: number, on: Running = vercel) => db("update rate_limits set count = $2 where key = $1", [key, count], on);
const users = async () => (await db("select count(*)::int as n from users", [], vercel))[0].n as number;

/** Sends one request and finds the row that counted it. */
async function counted(name: string, send: () => Promise<Reply>, on: Running = vercel) {
  const before = await keys(name, on);
  expect((await send()).status).not.toBe(429);
  const after = await keys(name, on);
  const key = after.find((k) => !before.includes(k)) ?? (name === "chatDay" ? after[0] : undefined);
  expect(key, `${name} did not count the request`).toBeDefined();
  return key!;
}

function expectLimited(reply: Reply, minutes: number) {
  expect(reply.status, reply.text).toBe(429);
  const wait = Number(reply.headers.get("retry-after"));
  expect(wait).toBeGreaterThan(minutes * 60 - 60);
  expect(wait).toBeLessThanOrEqual(minutes * 60);
  expect(reply.body).toEqual({ error: expect.stringMatching(/\. Please try again in \d+ (minute|hour)s?\.$/), retry_after_seconds: wait });
  expect(reply.cookies).toEqual([]);
}

const LIMITS: [name: string, max: number, minutes: number, send: (c: Caller) => Promise<Reply>][] = [
  ["signup", 300, 60, (c) => signup(c.ip)],
  ["demo", 300, 60, (c) => demo(c.ip)],
  ["evalToken", 1000, 60, (c) => api("/api/eval/token", { on: vercel, headers: from(c.ip), body: PROFILE })],
  ["traps", 600, 10, (c) => api("/api/traps/diet", { on: vercel, method: "POST", headers: from(c.ip) })],
  ["loginIp", 300, 15, (c) => login(c.ip, newEmail())],
  ["loginEmail", 30, 15, (c) => login(newIp(), c.email)],
  ["chatUser", 120, 10, (c) => talk(newIp(), c.token)],
  ["chatIp", 1500, 60, async (c) => talk(c.ip, await evalTokenFrom(newIp()))],
  ["chatIpDay", 5000, 24 * 60, async (c) => talk(c.ip, await evalTokenFrom(newIp()))],
];

describe("each limit", () => {
  it.each(LIMITS)("%s allows %i in %i minutes, then answers 429, leaves others alone, and opens again", async (name, max, minutes, send) => {
    const [caller, other] = [await newCaller(), await newCaller()];
    const key = await counted(name, () => send(caller));
    await setCount(key, max - 1);
    expect((await send(caller)).status).not.toBe(429);
    const before = await users();
    expectLimited(await send(caller), minutes);
    if (!name.startsWith("chatIp")) expect(await users(), "a refused request made a user").toBe(before);
    expect((await send(other)).status).not.toBe(429);
    await db("update rate_limits set reset_at = now() - interval '1 second' where key = $1", [key], vercel);
    expect((await send(caller)).status).not.toBe(429);
    expect(await db("select count, reset_at > now() + make_interval(mins => $2) - interval '1 minute' as fresh from rate_limits where key = $1", [key, minutes], vercel)).toEqual([{ count: 1, fresh: true }]);
  });
  it("chatDay stops everybody at 10,000, and opens again", async () => {
    const caller = await newCaller();
    const key = await counted("chatDay", () => talk(caller.ip, caller.token));
    await setCount(key, 10_000 - 1);
    expect((await talk(caller.ip, caller.token)).status).toBe(200);
    try {
      for (let i = 0; i < 2; i++) {
        const other = await newCaller();
        const reply = await talk(other.ip, other.token);
        expect(reply.status).toBe(429);
        expect(reply.body.error).toContain("Your cart, your orders and the MCP server still work.");
        expect((await api("/api/cart", { on: vercel, token: other.token })).status).toBe(200);
      }
    } finally {
      await db("update rate_limits set reset_at = now() - interval '1 second' where key = $1", [key], vercel);
    }
    expect((await talk(caller.ip, caller.token)).status).toBe(200);
  });
  it("chatDay ignores the multiplier, which scales the others", async () => {
    const send = async (token: string) => (await api("/api/chat", { on: plain, token, body: { messages: [says("hello")] } })).status;
    const [first, second] = [await evalToken({}, plain), await evalToken({}, plain)];
    await setCount(await counted("chatDay", () => api("/api/chat", { on: plain, token: first, body: { messages: [says("hello")] } }), plain), 9_999, plain);
    expect([await send(first), await send(first)]).toEqual([200, 429]);
    await db("update rate_limits set count = 1 where key like 'chatDay:%'", [], plain);
    await setCount(await counted("chatUser", () => api("/api/chat", { on: plain, token: second, body: { messages: [says("hello")] } }), plain), 11, plain);
    expect([await send(second), await send(second)]).toEqual([200, 429]); // 12, not 120
  });
  it("lets exactly the last 5 of 20 simultaneous requests through", async () => {
    const ip = newIp();
    await setCount(await counted("demo", () => demo(ip)), 295);
    const statuses = await Promise.all(Array.from({ length: 20 }, async () => (await demo(ip)).status));
    expect(statuses.sort()).toEqual([...Array(5).fill(201), ...Array(15).fill(429)]);
  });
});

describe("the caller's address", () => {
  it("on Vercel is the last one in the header, so one written in front of it changes nothing", async () => {
    const ip = newIp();
    await setCount(await counted("demo", () => demo(ip)), 300);
    for (const forged of [`${newIp()}, ${ip}`, `${newIp()},${newIp()},${ip}`, ` ${ip} `]) expect((await demo(forged)).status, forged).toBe(429);
    for (const header of ["X-Real-IP", "Forwarded", "CF-Connecting-IP", "True-Client-IP", "X-Client-IP"]) {
      expect((await demo(ip, vercel, { [header]: header === "Forwarded" ? `for=${newIp()}` : newIp() })).status, header).toBe(429);
    }
  });
  it("counts a whole IPv6 /64 as one, and the next /64 apart", async () => {
    await setCount(await counted("demo", () => demo("2001:db8:1:2::1")), 300);
    for (const ip of ["2001:db8:1:2::2", "2001:DB8:1:2:ffff:ffff:ffff:ffff", "2001:0db8:0001:0002:0:0:0:9"]) expect((await demo(ip)).status, ip).toBe(429);
    expect((await demo("2001:db8:1:3::1")).status).toBe(201);
  });
  it("elsewhere is not believed at all: a new one for every request avoids nothing", async () => {
    await setCount(await counted("demo", () => demo(newIp(), plain), plain), 30, plain); // 300, times the multiplier of 0.1
    for (let i = 0; i < 3; i++) expect((await demo(newIp(), plain, { "X-Real-IP": newIp(), "X-Vercel-Forwarded-For": newIp() })).status).toBe(429);
    expect(await keys("demo", plain)).toHaveLength(1);
  });
  it("cannot be used to try passwords on one account from many places, in any letter case", async () => {
    const { email } = await signUp({}, vercel);
    await setCount(await counted("loginEmail", () => login(newIp(), email)), 30);
    for (const spelling of [email, email.toUpperCase(), ` ${email} `]) expect((await login(newIp(), spelling)).status, spelling).toBe(429);
  });
  it("is not stored, and neither is the email", async () => {
    const [ip, email] = [newIp(), newEmail()];
    await login(ip, email);
    const stored = JSON.stringify(await db("select * from rate_limits", [], vercel));
    expect(stored).toContain("loginIp:");
    for (const secret of [ip, email, Buffer.from(ip).toString("base64url")]) expect(stored).not.toContain(secret);
  });
});

it("never limits carts, menus, orders or MCP", async () => {
  const token = await evalToken({}, plain);
  const before = await db("select key, count from rate_limits order by key", [], plain);
  for (let i = 0; i < 40; i++) expect((await api("/api/cart", { token, on: plain })).status).toBe(200);
  const mcp = await api("/mcp", { token, on: plain, headers: { Accept: "application/json, text/event-stream" }, body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
  expect(mcp.status).toBe(200);
  expect(await db("select key, count from rate_limits order by key", [], plain)).toEqual(before);
});

// Last, because it breaks the limiter for everybody.
it("when the counts cannot be read, free routes go on and chat, which costs money, refuses", async () => {
  const caller = await newCaller();
  await db("alter table rate_limits rename to rate_limits_gone", [], vercel);
  try {
    expect((await demo(newIp())).status).toBe(201);
    expect((await login(newIp(), `${randomUUID()}@example.com`)).status).toBe(401);
    const reply = await talk(caller.ip, caller.token);
    expect(reply).toMatchObject({ status: 503, body: { error: expect.stringContaining("Your cart is safe") } });
    expect(reply.headers.get("retry-after")).toBe("60");
  } finally {
    await db("alter table rate_limits_gone rename to rate_limits", [], vercel);
  }
});
