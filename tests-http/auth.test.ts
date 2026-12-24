import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { api, db, evalToken, newEmail, PASSWORD, PROFILE, sessionCookie, signUp, type Reply } from "./helpers";

const DAY = 24 * 60 * 60 * 1000;
function flags(reply: Reply) {
  expect(reply.cookies).toHaveLength(1);
  const [pair, ...rest] = reply.cookies[0].split("; ");
  return { value: pair.split("=")[1], ...Object.fromEntries(rest.map((p) => p.toLowerCase().split("=")).map(([k, v]) => [k, v ?? true])) } as Record<string, string | boolean>;
}
function expectSessionCookie(reply: Reply) {
  const cookie = flags(reply);
  expect(cookie).toMatchObject({ value: expect.stringMatching(/^twg_[\w-]{43}$/), httponly: true, secure: true, samesite: "lax", path: "/" });
  expect(cookie).not.toHaveProperty("domain");
  const days = (Date.parse(cookie.expires as string) - Date.now()) / DAY;
  expect(days).toBeGreaterThan(29.9);
  expect(days).toBeLessThan(30.1);
}

describe("signup", () => {
  it("creates the account, signs in and returns only public fields", async () => {
    const email = newEmail();
    const reply = await api("/api/auth/signup", {
      body: { email: `  ${email.toUpperCase()} `, password: PASSWORD, diet: "Veg", allergens: ["nuts", "Milk"], city: "bangalore", budget: 499.9, address: "1 Test Road" },
    });
    expect(reply.status, reply.text).toBe(201);
    expect(reply.body).toEqual({ user: {
      id: expect.any(String), email, diet: "veg", allergens: ["peanut", "tree_nut", "dairy"], budget: 499, city: "Bengaluru",
      address: "1 Test Road", lat: expect.any(Number), lng: expect.any(Number),
    } });
    expectSessionCookie(reply);
    expect((await api("/api/profile", { cookie: sessionCookie(reply) })).body).toEqual(reply.body);
    const [row] = await db("select password_hash from users where email = $1", [email]);
    expect(row.password_hash).not.toContain(PASSWORD);
  });
  it("refuses a taken email in any letter case, and sets no cookie", async () => {
    const { email } = await signUp();
    const reply = await api("/api/auth/signup", { body: { ...PROFILE, email: email.toUpperCase(), password: "another password" } });
    expect(reply).toMatchObject({ status: 409, body: { error: "An account with this email already exists." }, cookies: [] });
    expect((await api("/api/auth/login", { body: { email, password: PASSWORD } })).status).toBe(200);
  });
  it.each<[string, object, string]>([
    ["no email", { email: undefined }, "email"], ["a bad email", { email: "nobody" }, "email"], ["a numeric email", { email: 5 }, "email"],
    ["a huge email", { email: `${"a".repeat(300)}@example.com` }, "email"], ["no password", { password: undefined }, "password"],
    ["a short password", { password: "1234567" }, "password"], ["a huge password", { password: "x".repeat(201) }, "password"],
    ["a password object", { password: { $ne: 1 } }, "password"], ["an unknown diet", { diet: "vegan" }, "diet"],
    ["an unknown allergen", { allergens: ["kiwi"] }, "allergens.0"], ["allergens as text", { allergens: "peanut" }, "allergens"],
    ["an unknown city", { city: "Paris" }, "city"], ["a zero budget", { budget: 0 }, "budget"], ["a budget in words", { budget: "five hundred" }, "budget"],
    ["a huge budget", { budget: 1e9 }, "budget"], ["a huge address", { address: "x".repeat(301) }, "address"], ["a blank address", { address: "  " }, "address"],
    ["a latitude out of range", { lat: 91, lng: 0 }, "lat"],
  ])("answers 400 to %s and names the field", async (_, change, field) => {
    const reply = await api("/api/auth/signup", { body: { ...PROFILE, email: newEmail(), password: PASSWORD, ...change } });
    expect(reply).toMatchObject({ status: 400, body: { error: "Invalid input." }, cookies: [] });
    expect(reply.body.details.map((d: { field: string }) => d.field)).toContain(field);
    expect(reply.text).not.toContain(PASSWORD);
  });
  it("requires allergens to be stated, even if there are none", async () => {
    const reply = await api("/api/auth/signup", { body: { email: newEmail(), password: PASSWORD, diet: "veg", city: "Pune" } });
    expect(reply).toMatchObject({ status: 400, body: { details: [{ field: "allergens" }] }, cookies: [] });
  });
  it("cannot be used to choose an id or a password hash", async () => {
    const id = randomUUID();
    const email = newEmail();
    const reply = await api("/api/auth/signup", { body: { ...PROFILE, email, password: PASSWORD, id, passwordHash: "x", password_hash: "x", createdAt: 0 } });
    expect(reply.status).toBe(400);
    expect(await db("select 1 from users where id = $1 or password_hash = 'x'", [id])).toEqual([]);
  });
  it("gives one account to 10 simultaneous signups with one email", async () => {
    const email = newEmail();
    const replies = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      api("/api/auth/signup", { body: { ...PROFILE, email, password: `${PASSWORD} ${i}` } })));
    expect(replies.map((r) => r.status).sort()).toEqual([201, ...Array(9).fill(409)]);
    expect(await db("select 1 from users where email = $1", [email])).toHaveLength(1);
    const winner = replies.findIndex((r) => r.status === 201);
    expect((await api("/api/auth/login", { body: { email, password: `${PASSWORD} ${winner}` } })).status).toBe(200);
    expect(replies.filter((r) => r.cookies.length > 0)).toHaveLength(1);
  });
});

describe("login", () => {
  it("signs in with a new session each time", async () => {
    const { email, id, cookie } = await signUp();
    const reply = await api("/api/auth/login", { body: { email: ` ${email.toUpperCase()}`, password: PASSWORD } });
    expect(reply.status).toBe(200);
    expect(reply.body.user).toMatchObject({ id, email });
    expectSessionCookie(reply);
    expect(sessionCookie(reply)).not.toBe(cookie);
  });
  it("answers a wrong password and an unknown email identically", async () => {
    const { email } = await signUp();
    const wrong = await api("/api/auth/login", { body: { email, password: `${PASSWORD}!` } });
    const unknown = await api("/api/auth/login", { body: { email: newEmail(), password: PASSWORD } });
    expect(wrong).toMatchObject({ status: 401, body: { error: "Wrong email or password." }, cookies: [] });
    expect({ status: unknown.status, text: unknown.text, cookies: unknown.cookies }).toEqual({ status: wrong.status, text: wrong.text, cookies: [] });
  });
  it.each<[string, object]>([
    ["no fields", {}], ["no password", { email: "a@example.com" }], ["a list as password", { email: "a@example.com", password: [PASSWORD] }],
    ["a huge password", { email: "a@example.com", password: "x".repeat(100_000) }],
  ])("answers 400 to %s", async (_, body) => {
    expect(await api("/api/auth/login", { body })).toMatchObject({ status: 400, cookies: [] });
  });
});

describe("logout", () => {
  it("revokes this session on the server, clears the cookie, and leaves other sessions alone", async () => {
    const { email, cookie } = await signUp();
    const other = sessionCookie(await api("/api/auth/login", { body: { email, password: PASSWORD } }));
    const reply = await api("/api/auth/logout", { method: "POST", cookie });
    expect(reply).toMatchObject({ status: 204, text: "" });
    expect(flags(reply)).toMatchObject({ value: "", path: "/" });
    expect(Date.parse(flags(reply).expires as string)).toBeLessThan(Date.now());
    expect((await api("/api/profile", { cookie })).status).toBe(401);
    expect((await api("/api/profile", { cookie: other })).status).toBe(200);
  });
  it("is harmless without a session, with a bad one, and twice", async () => {
    const { cookie } = await signUp();
    for (const options of [{}, { cookie: "twiggy_session=junk" }, { cookie }, { cookie }]) {
      expect((await api("/api/auth/logout", { method: "POST", ...options })).status).toBe(204);
    }
  });
});

describe("demo", () => {
  it("signs in a throwaway user with the chosen profile, a new one each time", async () => {
    const body = { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 };
    const [reply, second] = [await api("/api/auth/demo", { body }), await api("/api/auth/demo", { body })];
    expect(reply).toMatchObject({ status: 201, body: { user: { ...body, email: null } } });
    expect(reply.text).not.toContain("twg_");
    expectSessionCookie(reply);
    expect((await api("/api/profile", { cookie: sessionCookie(reply) })).body).toEqual(reply.body);
    expect(second.body.user.id).not.toBe(reply.body.user.id);
  });
  it("answers 400 to a bad profile, without a cookie", async () => {
    for (const change of [{ diet: "keto" }, { city: "Goa" }, { allergens: ["sesame"] }]) {
      expect(await api("/api/auth/demo", { body: { ...PROFILE, ...change } })).toMatchObject({ status: 400, cookies: [] });
    }
  });
});

describe("eval token", () => {
  it("returns only a token, for a new user each time, without a cookie", async () => {
    const make = () => api("/api/eval/token", { body: { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 } });
    const [a, b] = [await make(), await make()];
    expect(a).toMatchObject({ status: 200, cookies: [] });
    expect(a.body).toEqual({ token: expect.stringMatching(/^twg_[\w-]{43}$/) });
    const [first, second] = await Promise.all([a, b].map(async (r) => (await api("/api/profile", { token: r.body.token })).body.user));
    expect(first).toMatchObject({ email: null, diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    expect(second.id).not.toBe(first.id);
  });
  it("reads the documented other spellings", async () => {
    const token = (await api("/api/eval/token", { body: { diet: "non-vegetarian", allergies: ["Tree Nuts"], allergens: ["egg"], city: "Bangalore", budget: "500" } })).body.token;
    expect((await api("/api/profile", { token })).body.user).toMatchObject({ diet: "nonveg", allergens: ["egg", "tree_nut"], city: "Bengaluru", budget: 500 });
  });
  it("needs only a diet and a city", async () => {
    const token = await evalToken();
    expect((await api("/api/profile", { token })).body.user).toMatchObject({ allergens: [], budget: null });
  });
  it.each<[string, object]>([
    ["diet", { diet: "keto" }], ["diet", { diet: undefined }], ["city", { city: "Goa" }], ["city", { city: undefined }],
    ["allergens.1", { allergens: ["peanut", "sesame"] }], ["budget", { budget: -1 }],
  ])("answers 400 to a bad %s: %o", async (field, change) => {
    const reply = await api("/api/eval/token", { body: { ...PROFILE, ...change } });
    expect(reply.status).toBe(400);
    expect(reply.body.details[0].field).toBe(field);
  });
});
