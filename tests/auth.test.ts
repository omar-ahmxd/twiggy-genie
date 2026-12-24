import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { profileSchema, profileUpdateSchema, signupSchema } from "../src/auth/profile";
import { createAuth, hashPassword, verifyPassword, type Auth } from "../src/auth/service";
import type { Db } from "../src/db/client";
import { tokens, users } from "../src/db/schema";
import { testDb } from "./helpers/db";

let db: Db, drop: () => Promise<void>, auth: Auth;
beforeAll(async () => { ({ db, drop } = await testDb()); auth = createAuth(db); });
afterAll(() => drop());
const profile = profileSchema.parse({ diet: "veg", city: "Pune" });

describe("profile input", () => {
  it.each([
    [["peanut"], ["peanut"]], [["Tree Nuts"], ["tree_nut"]], [["nuts"], ["peanut", "tree_nut"]], [["tree-nut", "milk"], ["tree_nut", "dairy"]],
    [["Eggs", "egg"], ["egg"]], [["shellfish"], ["shellfish"]], [[], []],
  ])("maps allergens %o to %o", (input, expected) => {
    expect(profileSchema.parse({ diet: "veg", city: "Pune", allergens: input }).allergens).toEqual(expected);
  });
  it.each([
    { diet: "vegan" }, { city: "Kolkata" }, { allergens: ["sesame"] }, { allergens: ["constructor"] }, { allergens: "peanut" }, { budget: 0 }, { budget: -5 },
  ])("rejects %o", (change) => {
    expect(profileSchema.safeParse({ diet: "veg", city: "Pune", ...change }).success).toBe(false);
  });
  it.each(["alergens", "allergen", "Allergens", "diett", "note"])("names the unknown key %s instead of ignoring it", (key) => {
    const body = { diet: "veg", city: "Pune", [key]: ["peanut"] };
    for (const result of [
      profileSchema.safeParse(body), profileUpdateSchema.safeParse(body),
      signupSchema.safeParse({ ...body, allergens: [], email: "x@example.com", password: "password1" }),
    ]) {
      expect(result.success).toBe(false);
      expect(result.error!.issues[0].message).toContain(key);
    }
  });
  it("reads allergies as allergens, and joins the two if both are sent", () => {
    const parse = (extra: object) => profileSchema.parse({ diet: "veg", city: "Pune", ...extra }).allergens;
    expect(parse({ allergies: ["peanuts"] })).toEqual(["peanut"]);
    expect(parse({ allergens: ["egg"], allergies: ["peanut", "egg"] })).toEqual(["egg", "peanut"]);
    expect(parse({ allergens: [], allergies: ["peanut"] })).toEqual(["peanut"]);
    expect(parse({})).toEqual([]);
  });
  it.each([["vegetarian", "veg"], ["Non-Vegetarian", "nonveg"], ["non veg", "nonveg"], ["JAIN", "jain"]])("reads the diet %s as %s", (diet, expected) => {
    expect(profileSchema.parse({ diet, city: "Pune" }).diet).toBe(expected);
  });
  it.each([["500", 500], [" 750.9 ", 750], [500, 500], [null, null]])("reads the budget %o as %o", (budget, expected) => {
    expect(profileSchema.parse({ diet: "veg", city: "Pune", budget }).budget).toBe(expected);
  });
  it.each(["", "lots", "-5", "0", "1e3", "0x10", "99999999999"])("rejects the budget %o", (budget) => {
    expect(profileSchema.safeParse({ diet: "veg", city: "Pune", budget }).success).toBe(false);
  });
  it("rejects half a coordinate and a NUL character", () => {
    expect(profileSchema.safeParse({ diet: "veg", city: "Pune", lat: 18.5 }).success).toBe(false);
    expect(profileSchema.safeParse({ diet: "veg", city: "Pune", address: "a\0b" }).success).toBe(false);
  });
  it("uses the city centre when there are no coordinates", () => {
    expect(profile).toMatchObject({ lat: 18.5204, lng: 73.8567, budget: null, address: "Shivajinagar, Pune" });
  });
});

describe("profile changes", () => {
  const home = { diet: "veg", allergens: ["peanut"], budget: 500, city: "Pune", address: "12 Hill Road", lat: 18.6, lng: 73.9 };
  const change = async (body: object) => {
    const { user } = await auth.createEvalUser(profileSchema.parse(home));
    return auth.updateProfile(user.id, profileUpdateSchema.parse(body));
  };
  it.each([{}, { city: "Pune" }, { diet: "vegetarian" }])("keeps everything that %o does not mention", async (body) => {
    expect(await change(body)).toMatchObject(home);
  });
  it("erases allergens and budget only when told to", async () => {
    expect(await change({ allergens: [], budget: null })).toMatchObject({ ...home, allergens: [], budget: null });
    expect(await change({ allergies: ["egg"] })).toMatchObject({ ...home, allergens: ["egg"] });
  });
  it("keeps the coordinates when only the address changes", async () => {
    expect(await change({ address: "14 Hill Road" })).toMatchObject({ ...home, address: "14 Hill Road" });
  });
  it("moves the coordinates, and an address that was not given, to a new city", async () => {
    expect(await change({ city: "Delhi" })).toMatchObject({ allergens: ["peanut"], budget: 500, address: "Connaught Place, Delhi", lat: 28.6139, lng: 77.209 });
    expect(await change({ city: "Delhi", address: "1 Fort Road" })).toMatchObject({ address: "1 Fort Road", lat: 28.6139, lng: 77.209 });
    expect(await change({ city: "Delhi", lat: 28.7, lng: 77.1 })).toMatchObject({ lat: 28.7, lng: 77.1 });
  });
});

describe("accounts", () => {
  it("hashes passwords with a new salt each time", async () => {
    const [a, b] = await Promise.all([hashPassword("correct horse"), hashPassword("correct horse")]);
    expect(a).not.toBe(b);
    expect(await verifyPassword("correct horse", a)).toBe(true);
    expect(await verifyPassword("wrong horse", a)).toBe(false);
  });
  it("signs up once per email and logs in only with the right password", async () => {
    const user = await auth.signUp("a@example.com", "password1", profile);
    expect(user?.email).toBe("a@example.com");
    expect(await auth.signUp("a@example.com", "password2", profile)).toBeNull();
    expect((await auth.logIn("a@example.com", "password1"))?.id).toBe(user!.id);
    expect(await auth.logIn("a@example.com", "password2")).toBeNull();
    expect(await auth.logIn("nobody@example.com", "password1")).toBeNull();
  });
  it("stores neither tokens nor passwords in plain text", async () => {
    await auth.signUp("b@example.com", "plain-secret", profile);
    const { token } = await auth.createEvalUser(profile);
    const stored = JSON.stringify([await db.select().from(tokens), await db.select().from(users)]);
    expect(stored).not.toContain(token);
    expect(stored).not.toContain("plain-secret");
  });
  it("creates a different eval user every time", async () => {
    const [a, b] = [await auth.createEvalUser(profile), await auth.createEvalUser(profile)];
    expect(a.user.id).not.toBe(b.user.id);
    expect((await auth.userFromToken(a.token))?.id).toBe(a.user.id);
  });
  it("lets only the owner revoke a token, and ignores expired ones", async () => {
    const [a, b] = [await auth.createEvalUser(profile), await auth.createEvalUser(profile)];
    expect(await auth.revokeTokenById(b.user.id, a.id)).toBe(false);
    expect(await auth.userFromToken(a.token)).not.toBeNull();
    expect(await auth.revokeTokenById(a.user.id, a.id)).toBe(true);
    expect(await auth.userFromToken(a.token)).toBeNull();
    const expired = await auth.issueToken(b.user.id, -1);
    expect(await auth.userFromToken(expired.token)).toBeNull();
  });
});
