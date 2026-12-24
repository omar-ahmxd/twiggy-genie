import { describe, expect, it } from "vitest";
import { add, api, evalToken, newEmail, PASSWORD, PROFILE, signUp } from "./helpers";

const put = (token: string, body: object) => api("/api/profile", { method: "PUT", token, body });
const get = async (token: string) => (await api("/api/profile", { token })).body.user;

describe("profile", () => {
  it("is replaced by PUT and read back by GET, with a cookie or a token", async () => {
    const { cookie, id, email } = await signUp();
    const change = { diet: "jain", allergens: ["soy"], city: "Pune", budget: 750, address: "5 Hill Road", lat: 18.5, lng: 73.8 };
    const reply = await api("/api/profile", { method: "PUT", cookie, body: change });
    expect(reply).toMatchObject({ status: 200, body: { user: { id, email, ...change } } });
    expect((await api("/api/profile", { cookie })).body).toEqual(reply.body);
  });
  it("clears allergens and budget when told to", async () => {
    const token = await evalToken({ allergens: ["peanut"], budget: 300 });
    expect((await put(token, { ...PROFILE, allergens: [], budget: null })).body.user).toMatchObject({ allergens: [], budget: null });
  });
  it("applies at once: a new allergy blocks the next cart call", async () => {
    const token = await evalToken();
    await put(token, { ...PROFILE, diet: "nonveg", allergens: ["peanut"] });
    const menu = (await api("/api/restaurants/R001/menu", { token })).body.dishes;
    const peanut = menu.find((d: { allergens: string[] }) => d.allergens.includes("peanut"));
    expect((await add(token, peanut.id)).body.reason).toBe("allergen");
  });
  it("answers 400 to bad values and changes nothing", async () => {
    const token = await evalToken({ allergens: ["peanut"], budget: 300 });
    const before = await get(token);
    for (const change of [{ diet: "vegan" }, { allergens: ["kiwi"] }, { allergens: [5] }, { allergens: null }, { allergens: Array(51).fill("soy") },
      { city: "Paris" }, { budget: "one" }, { budget: 0 }, { budget: 1e15 }, { address: 5 }, { address: "x".repeat(301) }, { lat: "1" }, { lng: 181 }]) {
      const reply = await put(token, { ...PROFILE, ...change });
      expect(reply.status, JSON.stringify(change)).toBe(400);
      expect(reply.body.details[0].field.split(".")[0]).toBe(Object.keys(change)[0]);
    }
    expect(await get(token)).toEqual(before);
  });
  it("cannot change the id, email or another user", async () => {
    const [mine, other] = [await evalToken(), await evalToken({ diet: "veg" })];
    const [before, theirs] = [await get(mine), await get(other)];
    expect((await put(mine, { ...PROFILE, id: theirs.id, user_id: theirs.id, email: newEmail(), passwordHash: PASSWORD })).status).toBe(400);
    expect(await get(mine)).toMatchObject({ id: before.id, email: null });
    expect(await get(other)).toEqual(theirs);
  });

  // Regression, now fixed: these keys were dropped in silence, so an allergy could be lost.
  it.each(["/api/eval/token", "/api/auth/demo", "/api/auth/signup", "/api/profile"])("%s never drops a misspelled allergens key", async (path) => {
    const token = await evalToken();
    const signup = path.endsWith("signup") && { email: newEmail(), password: PASSWORD, allergens: [] };
    for (const key of ["allergies", "allergy", "Allergens"]) {
      const reply = await api(path, { method: path === "/api/profile" ? "PUT" : "POST", token, body: { diet: "veg", city: "Pune", [key]: ["peanut"], ...signup } });
      if (reply.status === 400) continue;
      const user = reply.body.user ?? await get(reply.body.token);
      expect(user.allergens, `${key} was ignored`).toEqual(["peanut"]);
    }
  });
  it("changes one field alone, and nothing for an empty object", async () => {
    const token = await evalToken({ allergens: ["peanut"], budget: 300, address: "5 Hill Road" });
    const before = await get(token);
    expect(await put(token, {})).toMatchObject({ status: 200, body: { user: before } });
    expect((await put(token, { budget: 900 })).body.user).toEqual({ ...before, budget: 900 });
    expect((await put(token, { allergens: [] })).body.user).toEqual({ ...before, budget: 900, allergens: [] });
  });
  it("replaces the old address when only the city changes, and refuses half a location", async () => {
    const token = await evalToken({ address: "5 Hill Road" });
    expect((await put(token, { city: "Pune" })).body.user).toMatchObject({ city: "Pune", address: "Shivajinagar, Pune" });
    expect((await put(token, { lat: 18 })).status).toBe(400);
  });
  // Regression, now fixed: an absent field was reset instead of kept.
  it.each(["/api/eval/token", "/api/auth/demo", "/api/auth/signup", "/api/profile"])("%s answers 400 to an unknown key and names it", async (path) => {
    const token = await evalToken({ allergens: ["soy"] });
    const signup = path.endsWith("signup") && { email: newEmail(), password: PASSWORD };
    const reply = await api(path, { method: path === "/api/profile" ? "PUT" : "POST", token, body: { ...PROFILE, alergens: ["peanut"], ...signup } });
    expect(reply).toMatchObject({ status: 400, body: { details: [{ field: "alergens" }] }, cookies: [] });
    expect((await get(token)).allergens).toEqual(["soy"]);
  });
  it("keeps allergens and budget that a PUT does not mention", async () => {
    const token = await evalToken({ allergens: ["peanut"], budget: 300 });
    expect((await put(token, { diet: "veg", city: "Bengaluru" })).status).toBe(200);
    expect(await get(token)).toMatchObject({ diet: "veg", allergens: ["peanut"], budget: 300 });
  });
  // The same defect for the address: orders would go to the city centre.
  it("keeps an address that a PUT in the same city does not mention", async () => {
    const home = { address: "5 Hill Road", lat: 12.9, lng: 77.6 };
    const token = await evalToken(home);
    expect((await put(token, { ...PROFILE, budget: 400 })).status).toBe(200);
    expect(await get(token)).toMatchObject(home);
  });
  // Regression, now fixed: NUL cannot be stored by Postgres and gave a 500.
  it("answers 400 to a NUL character in the address", async () => {
    expect((await put(await evalToken(), { ...PROFILE, address: "a\u0000b" })).status).toBe(400);
  });
});

describe("tokens", () => {
  it("creates a token that works, and DELETE stops it at once", async () => {
    const { cookie, id } = await signUp();
    const made = await api("/api/tokens", { method: "POST", cookie });
    expect(made.status).toBe(201);
    expect(made.body).toEqual({ id: expect.any(String), token: expect.stringMatching(/^twg_[\w-]{43}$/), expires_at: expect.any(String) });
    expect((Date.parse(made.body.expires_at) - Date.now()) / 86_400_000).toBeCloseTo(90, 1);
    expect((await get(made.body.token)).id).toBe(id);
    expect(await api(`/api/tokens/${made.body.id}`, { method: "DELETE", cookie })).toMatchObject({ status: 204, text: "" });
    expect((await api("/api/profile", { token: made.body.token })).status).toBe(401);
    expect((await api("/api/profile", { cookie })).status).toBe(200);
  });
  it("answers 404 to another user's token, which keeps working", async () => {
    const [mine, other] = [await evalToken(), await evalToken()];
    const theirs = (await api("/api/tokens", { method: "POST", token: other })).body;
    expect(await api(`/api/tokens/${theirs.id}`, { method: "DELETE", token: mine })).toMatchObject({ status: 404, body: { error: "No such token." } });
    expect((await api("/api/profile", { token: theirs.token })).status).toBe(200);
  });
  it.each(["00000000-0000-4000-8000-000000000000", "not-a-uuid", "%00", "1' or '1'='1", "x".repeat(3000)])("answers 404 to the unknown id %s", async (id) => {
    expect((await api(`/api/tokens/${id}`, { method: "DELETE", token: await evalToken() })).status).toBe(404);
  });
});

