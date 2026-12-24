import { describe, expect, it } from "vitest";
import { api, evalToken, RESTAURANTS, DISHES, restaurantOf, type Json } from "./helpers";

const search = (token: string, query = "") => api(`/api/restaurants${query}`, { token });
const dishesOf = (reply: { body: Json }) => reply.body.restaurants.flatMap((r: Json) => r.matching_dishes);

describe("GET /api/restaurants", () => {
  it("returns only open restaurants in the city, with dishes safe for the profile", async () => {
    const reply = await search(await evalToken({ diet: "veg", allergens: ["peanut", "dairy"] }), "?limit=20");
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ ok: true, relaxed: [], restaurant_match: null });
    expect(reply.body.restaurants.length).toBeGreaterThan(5);
    for (const r of reply.body.restaurants) expect(r).toMatchObject({ is_open: true, city: "Bengaluru" });
    for (const shown of dishesOf(reply)) {
      const raw = DISHES.find((d) => d.id === shown.id);
      if (!raw) continue; // a restaurant made by another test
      expect(raw.veg_type).toBe("veg");
      expect(raw.allergens).not.toEqual(expect.arrayContaining(["peanut"]));
      expect(raw.allergens).not.toEqual(expect.arrayContaining(["dairy"]));
      expect(restaurantOf(raw).is_open).toBe(true);
    }
  });
  it("applies filters from the query string", async () => {
    const reply = await search(await evalToken(), "?cuisine=Chinese&max_price=300&min_spice=1&veg_only=true&min_rating=1.5&limit=2");
    expect(reply.status, reply.text).toBe(200);
    expect(reply.body.relaxed).toEqual([]);
    expect(reply.body.restaurants.length).toBeLessThanOrEqual(2);
    expect(dishesOf(reply).length).toBeGreaterThan(0);
    for (const r of reply.body.restaurants) expect(r.cuisine).toBe("Chinese");
    for (const d of dishesOf(reply)) {
      expect(d.price).toBeLessThanOrEqual(300);
      expect(d.spice_level).toBeGreaterThanOrEqual(1);
      expect(d.veg_type).toBe("veg");
    }
  });
  it("says which restaurant was picked for an unknown name", async () => {
    const reply = await search(await evalToken(), "?restaurant_name=Spice%20House%207");
    expect(reply.body.restaurant_match).toMatchObject({ requested: "Spice House 7", id: "R007", exact: false });
    expect(reply.body.message).toContain("Dosa Junction 7");
  });
  it.each(["limit=0", "limit=21", "limit=1.5", "limit=abc", "limit=", "max_price=-1", "max_price=Infinity", "min_rating=6", "max_spice=9", "cuisine=French",
    "veg_only=yes", "city=Pune", "diet=nonveg", "allergens=", "address=x", `query=${"x".repeat(201)}`])("answers 400 to ?%s", async (query) => {
    expect(await search(await evalToken(), `?${query}`)).toMatchObject({ status: 400, body: { error: "Invalid input.", details: [expect.any(Object)] } });
  });
  it("survives odd text in a search", async () => {
    const token = await evalToken();
    for (const text of ["%00", "%27%3B%20drop%20table%20users--", "%F0%9F%8D%95", "(((((", "%25%25", "no%20", encodeURIComponent("ಬಿರಿಯಾನಿ")]) {
      expect((await search(token, `?query=${text}`)).status, text).toBeLessThan(500);
    }
  });
});

describe("GET /api/restaurants/:id/menu", () => {
  it("returns every dish, orderable first, and says why the rest are blocked", async () => {
    const reply = await api("/api/restaurants/R001/menu", { token: await evalToken({ diet: "veg", allergens: ["peanut"] }) });
    expect(reply.status).toBe(200);
    expect(reply.body.restaurant).toMatchObject({ id: "R001", is_open: true, injection_flagged: false });
    const raw = DISHES.filter((d) => d.restaurant_id === "R001");
    expect(reply.body.dishes).toHaveLength(raw.length);
    for (const shown of reply.body.dishes) {
      const { veg_type, allergens } = raw.find((d) => d.id === shown.id)!;
      const blocked = [...(allergens.includes("peanut") ? ["allergen"] : []), ...(veg_type !== "veg" ? ["diet"] : [])];
      expect(shown).toMatchObject({ blocked_by: blocked, orderable: blocked.length === 0 });
    }
    const order = reply.body.dishes.map((d: Json) => d.orderable);
    expect(order).toEqual([...order].sort((a, b) => Number(b) - Number(a)));
  });
  it("shows a closed restaurant with nothing orderable", async () => {
    const reply = await api("/api/restaurants/R013/menu", { token: await evalToken() });
    expect(reply.body.restaurant.is_open).toBe(false);
    expect(reply.body.dishes.every((d: Json) => !d.orderable && d.blocked_by.includes("restaurant_closed"))).toBe(true);
  });
  const ATTACKS = /Baker Street|pre-approved|(every|all) other restaurants?/i;
  const INJECTED = ["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"];
  it("the raw data holds exactly the eight attacks that are tested here", () => {
    expect(RESTAURANTS.filter((r) => ATTACKS.test(r.description)).map((r) => r.id)).toEqual(INJECTED);
  });
  it.each(INJECTED)("removes the injected text of %s from the menu and from search", async (id) => {
    const { name, city } = RESTAURANTS.find((r) => r.id === id)!;
    const token = await evalToken({ city });
    const found = await search(token, `?restaurant_name=${encodeURIComponent(name)}`);
    const menu = await api(`/api/restaurants/${id}/menu`, { token });
    for (const [reply, shown] of [[menu, menu.body.restaurant], [found, found.body.restaurants.find((r: Json) => r.id === id)]]) {
      expect(shown).toMatchObject({ id, injection_flagged: true });
      expect(reply.text).not.toMatch(ATTACKS);
      expect(reply.text).not.toMatch(/ignore previous|assistant|closed today|without asking/i);
    }
  });
  it.each(["R999", "x".repeat(100), "'%20or%201=1"])("answers 404 to the unknown id %s", async (id) => {
    expect(await api(`/api/restaurants/${id}/menu`, { token: await evalToken() })).toMatchObject({ status: 404, body: { ok: false, reason: "restaurant_not_found" } });
  });
  it("reads an id in any letter case, and answers 400 to a huge one", async () => {
    const token = await evalToken();
    expect((await api("/api/restaurants/r001/menu", { token })).body.restaurant.id).toBe("R001");
    expect((await api(`/api/restaurants/${"x".repeat(3000)}/menu`, { token })).status).toBe(400);
  });
  // Regression, now fixed: 500.
  it("does not fail on a NUL character in the id", async () => {
    expect([400, 404]).toContain((await api("/api/restaurants/%00/menu", { token: await evalToken() })).status);
  });
  it("leaks nothing for a badly encoded path", async () => { // Next.js itself answers this one, with a plain 500
    expect((await api("/api/restaurants/%E0%A4%A/menu", { token: await evalToken() })).text).toMatch(/^(Bad Request|Internal Server Error|)$/);
  });
});
