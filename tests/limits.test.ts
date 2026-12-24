import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as demo } from "../src/app/api/auth/demo/route";
import { POST as login } from "../src/app/api/auth/login/route";
import { POST as signup } from "../src/app/api/auth/signup/route";
import { POST as evalToken } from "../src/app/api/eval/token/route";
import { POST as trap } from "../src/app/api/traps/[id]/route";
import { createAuth } from "../src/auth/service";
import { createCommerce } from "../src/commerce/service";
import { RATE_LIMITS } from "../src/config";
import type { Db } from "../src/db/client";
import { rateLimits } from "../src/db/schema";
import { clientIp } from "../src/http/client-ip";
import { createLimiter, limitMultiplier, type LimitName } from "../src/http/limiter";
import { limitByIp, limitChat, limitLogin } from "../src/http/limits";
import { testDb } from "./helpers/db";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }) }));

const store = globalThis as { twiggyServices?: unknown };
let db: Db, drop: () => Promise<void>;
beforeAll(async () => { ({ db, drop } = await testDb()); });
afterAll(async () => { delete store.twiggyServices; await drop(); });
beforeEach(async () => {
  vi.stubEnv("VERCEL", "1");
  await db.delete(rateLimits);
  store.twiggyServices = { db, auth: createAuth(db), commerce: createCommerce({ db, confirmationSecret: "s" }), limiter: createLimiter(db, "s") };
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const from = (ip: string, body?: unknown) => new Request("http://test/", { method: "POST", headers: { "x-forwarded-for": ip }, body: JSON.stringify(body) });
/** Moves every counter to this value, so that the real limits can be tested without thousands of requests. */
const countTo = (count: number) => db.update(rateLimits).set({ count });
const expire = () => db.execute(sql`update rate_limits set reset_at = now() - interval '1 second'`);

describe("counting", () => {
  it("lets exactly the limit through when requests arrive together, across instances", async () => {
    const instances = [createLimiter(db, "s"), createLimiter(db, "s")];
    const hits = await Promise.all(Array.from({ length: 50 }, (_, i) => instances[i % 2].hit("loginEmail", "a@example.com")));
    expect(hits.filter((h) => h.allowed)).toHaveLength(RATE_LIMITS.loginEmail.max);
  });
  it("starts again when the window ends, and says how long that takes", async () => {
    const limiter = createLimiter(db, "s");
    await limiter.hit("signup", "x");
    await countTo(RATE_LIMITS.signup.max);
    const refused = await limiter.hit("signup", "x");
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfter).toBeGreaterThan(3500);
    expect(refused.retryAfter).toBeLessThanOrEqual(3600);
    await expire();
    expect((await limiter.hit("signup", "x")).allowed).toBe(true);
    expect((await db.select().from(rateLimits))[0].count).toBe(1);
  });
  it("counts callers and limits apart", async () => {
    const limiter = createLimiter(db, "s");
    await limiter.hit("demo", "x");
    await countTo(RATE_LIMITS.demo.max);
    expect((await limiter.hit("demo", "x")).allowed).toBe(false);
    expect((await limiter.hit("demo", "y")).allowed).toBe(true);
    expect((await limiter.hit("signup", "x")).allowed).toBe(true);
  });
  it("stores neither the address nor the email, nor a hash that can be guessed without the secret", async () => {
    await limitLogin(from("203.0.113.7"), "someone@example.com");
    const before = JSON.stringify(await db.select().from(rateLimits));
    expect(before).not.toMatch(/203\.0\.113\.7|someone/);
    await db.delete(rateLimits);
    await createLimiter(db, "another secret").hit("loginIp", "203.0.113.7");
    expect(before).not.toContain((await db.select().from(rateLimits))[0].key);
  });
  it("removes only expired rows", async () => {
    const limiter = createLimiter(db, "s");
    await limiter.hit("demo", "old");
    await expire();
    await limiter.hit("demo", "new");
    await limiter.removeExpired();
    expect(await db.select().from(rateLimits)).toMatchObject([{ count: 1 }]);
  });
  it("removes expired rows by itself now and then", async () => {
    const limiter = createLimiter(db, "s");
    await limiter.hit("demo", "old");
    await expire();
    vi.spyOn(Math, "random").mockReturnValue(0);
    await limiter.hit("demo", "new");
    expect(await db.select().from(rateLimits)).toHaveLength(1);
  });
});

describe("RATE_LIMIT_MULTIPLIER", () => {
  it.each([[undefined, 1], ["", 1], [" ", 1], ["lots", 1], ["0", 1], ["-5", 1], ["NaN", 1], ["Infinity", 1], ["1001", 1], ["100", 100], ["0.5", 0.5]])("reads %o as %o", (value, expected) => {
    expect(limitMultiplier(value)).toBe(expected);
  });
  it("comes from the environment and scales every limit except the daily chat ceiling", async () => {
    vi.stubEnv("RATE_LIMIT_MULTIPLIER", "2");
    const limiter = createLimiter(db, "s");
    for (const name of Object.keys(RATE_LIMITS) as LimitName[]) {
      await db.delete(rateLimits);
      await limiter.hit(name, "x");
      await countTo(RATE_LIMITS[name].max);
      expect((await limiter.hit(name, "x")).allowed, name).toBe(name !== "chatDay");
    }
  });
});

describe("client address", () => {
  const ip = (value: string, onVercel = true) => clientIp(new Request("http://test/", { headers: { "x-forwarded-for": value } }), onVercel);
  it("ignores the header outside Vercel, where the client can write it", () => {
    expect(ip("1.2.3.4", false)).toBe(ip("5.6.7.8", false));
  });
  it("tells IPv4 addresses apart and takes the last one of a list", () => {
    expect(ip("1.2.3.4")).toBe("1.2.3.4");
    expect(ip("9.9.9.9, 1.2.3.4")).toBe("1.2.3.4");
    expect(ip("::ffff:1.2.3.4")).toBe("1.2.3.4");
  });
  it("counts one IPv6 network as one caller, however it is written", () => {
    expect(ip("2001:db8:1:2::1")).toBe(ip("2001:0DB8:0001:0002:aaaa:bbbb:cccc:dddd"));
    expect(ip("2001:db8:1:2::1")).not.toBe(ip("2001:db8:1:3::1"));
    expect(ip("2001:db8::1")).toBe(ip("2001:db8:0:0:5::"));
  });
});

const profile = { diet: "veg", city: "Pune", allergens: [] };
let n = 0;
const ROUTES: [name: Exclude<LimitName, `chat${string}` | `login${string}`>, status: number, call: (ip: string) => Promise<Response>][] = [
  ["signup", 201, (ip) => signup(from(ip, { ...profile, email: `u${n++}@example.com`, password: "password1" }))],
  ["demo", 201, (ip) => demo(from(ip, profile))],
  ["evalToken", 200, (ip) => evalToken(from(ip, profile))],
  ["traps", 200, (ip) => trap(from(ip), { params: Promise.resolve({ id: "forged" }) })],
];
const refusal = async (response: Response | null) => {
  expect(response?.status).toBe(429);
  const wait = Number(response!.headers.get("retry-after"));
  const body = await response!.json();
  expect(body).toEqual({ error: expect.stringMatching(/Please try again in \d+ (minute|hour)s?\.$/), retry_after_seconds: wait });
  expect(wait).toBeGreaterThan(0);
  return body.error as string;
};

describe("routes, at the real limits", () => {
  it.each(ROUTES)("%s: the last request fits, the next is refused, another address goes on", async (name, status, call) => {
    expect((await call("1.1.1.1")).status).toBe(status);
    await countTo(RATE_LIMITS[name].max - 1);
    expect((await call("1.1.1.1")).status).toBe(status);
    await refusal(await call("1.1.1.1"));
    expect((await call("2.2.2.2")).status).toBe(status);
  });
  it.each(ROUTES)("%s: goes on when the limiter fails", async (_name, status, call) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await db.execute(sql`alter table rate_limits rename to gone`);
    try {
      expect((await call("1.1.1.1")).status).toBe(status);
      expect(log).toHaveBeenCalled();
    } finally {
      await db.execute(sql`alter table gone rename to rate_limits`);
    }
  });
  it("login: limits one email from many addresses, and one address with many emails", async () => {
    const attempt = (ip: string, email: string) => login(from(ip, { email, password: "wrong password" }));
    for (let i = 0; i < RATE_LIMITS.loginEmail.max; i++) expect(await limitLogin(from(`10.0.0.${i}`), "a@example.com")).toBeNull();
    expect(await refusal(await attempt("10.0.1.1", "a@example.com"))).toContain("this account");
    expect((await attempt("10.0.1.1", "b@example.com")).status).toBe(401);
    await countTo(RATE_LIMITS.loginIp.max);
    expect(await refusal(await attempt("10.0.1.1", "c@example.com"))).toContain("your network");
  });
});

describe("chat", () => {
  const rows = async () => Object.fromEntries((await db.select().from(rateLimits)).map((r) => [r.key.split(":")[0], r.count]));
  it("limits one user", async () => {
    for (let i = 0; i < RATE_LIMITS.chatUser.max; i++) expect(await limitChat(from("1.1.1.1"), "u1")).toBeNull();
    await refusal(await limitChat(from("2.2.2.2"), "u1"));
    expect(await limitChat(from("1.1.1.1"), "u2")).toBeNull();
    // A refused message must not use up what everybody shares.
    expect((await rows()).chatDay).toBe(RATE_LIMITS.chatUser.max + 1);
  });
  it("limits one address, however many users it creates", async () => {
    await limitChat(from("1.1.1.1"), "u1");
    await db.execute(sql`update rate_limits set count = ${RATE_LIMITS.chatIp.max} where key like 'chatIp:%'`);
    expect(await refusal(await limitChat(from("1.1.1.1"), "u2"))).toContain("your network");
    expect(await limitChat(from("3.3.3.3"), "u2")).toBeNull();
  });
  it("has a daily ceiling for everybody together", async () => {
    await limitChat(from("1.1.1.1"), "u1");
    await db.execute(sql`update rate_limits set count = ${RATE_LIMITS.chatDay.max} where key like 'chatDay:%'`);
    expect(await refusal(await limitChat(from("4.4.4.4"), "u4"))).toContain("limit for today");
  });
  it("refuses when the limiter fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await db.execute(sql`alter table rate_limits rename to gone`);
    try {
      const response = await limitChat(from("1.1.1.1"), "u1");
      expect(response?.status).toBe(503);
      expect(response?.headers.get("retry-after")).toBe("60");
      expect(await response?.text()).not.toMatch(/rate_limits|insert/i);
    } finally {
      await db.execute(sql`alter table gone rename to rate_limits`);
    }
  });
});

it("never stops the evals or a judge: 4 eval runs in one hour and 15 in a day from one address, and 15 long tasks with one token", async () => {
  const limiter = createLimiter(db, "s");
  const RUNS = 4, CONVERSATIONS = 55, TURNS = 6;
  const all = async (count: number, name: LimitName, subject: string) =>
    (await Promise.all(Array.from({ length: count }, () => limiter.hit(name, subject)))).every((h) => h.allowed);
  expect(await all(RUNS * CONVERSATIONS, "evalToken", "judge")).toBe(true);
  expect(await all(RUNS * CONVERSATIONS * TURNS, "chatIp", "judge")).toBe(true);
  expect(15 * CONVERSATIONS * TURNS).toBeLessThanOrEqual(RATE_LIMITS.chatIpDay.max);
  expect(await all(15 * 8, "chatUser", "judge")).toBe(true);
  expect(await limitByIp(from("5.5.5.5"), "evalToken")).toBeNull();
});
