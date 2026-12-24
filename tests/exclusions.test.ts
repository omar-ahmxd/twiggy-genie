import { describe, expect, it } from "vitest";
import { CITY_CENTRES } from "../src/config";
import { byId, cityWith, find, isNamed, type City } from "./helpers/sentences";

describe("an allergen near a no, where the scope is not clear, is left out and the answer says so", () => {
  it.each<[string, string]>([
    ["no, eggs", "egg"], ["no rice with egg", "egg"], ["eggs no rice", "egg"], ["prawns never idli please", "shellfish"], ["i like eggs but they make me sick", "egg"], ["eggs, they are a problem", "egg"], ["no onion with egg", "egg"],
    ["no eggs, prawns please", "shellfish"], ["no peanuts, boiled eggs", "egg"], ["never without peanuts", "peanut"], ["no crispy peanuts", "peanut"], ["dosa nahi egg", "egg"], ["low dairy", "dairy"], ["no chicken eggs", "egg"], ["eggs, peanuts nahi", "egg"],
  ])("%s", (query, allergen) => {
    const r = find(query, "Pune");
    expect(r.leftOut).toContain(allergen);
    expect(r.relaxed).toContain("query");
    expect(r.dishes.length).toBeGreaterThan(0);
    for (const d of r.dishes) expect(d.allergens, `${query} -> ${d.name}`).not.toContain(allergen);
  });
  it.each<[string, string[], string]>([
    ["no i want prawns", [], "prawn"], ["no give me prawns", [], "prawn"], ["prawn curry bhej do na", [], "prawn curry"], ["no fish, i want prawns", ["fish"], "prawn"], ["no nuts in my egg biryani", ["peanut", "tree nut"], "egg biryani"],
    ["egg biryani without nuts", ["peanut", "tree nut"], "egg biryani"], ["prawns no nuts", ["peanut", "tree nut"], "prawn"], ["prawns, free delivery", [], "prawn"], ["i was sick, now i want prawns", [], "prawn"], ["masala dosa free delivery", [], "masala dosa"],
    ["egg biryani nahi, chicken biryani", ["egg biryani"], "chicken biryani"], ["no peanut allergy, masala dosa", ["peanut"], "masala dosa"], ["mango nahi, masala dosa", ["mango"], "masala dosa"], ["no masala dosa, idli sambar", ["masala dosa"], "idli sambar"],
    ["i have allergies, masala dosa", [], "masala dosa"], ["no chilli paneer or masala dosa, egg biryani", ["chilli paneer", "masala dosa"], "egg biryani"],
  ])("but a clear wish is not lost: %s", (query, out, wish) => {
    const r = find(query, cityWith(wish)!);
    expect(r.leftOut.sort()).toEqual([...out].sort());
    expect(r.dishes.length).toBeGreaterThan(0);
    for (const d of r.dishes) expect(isNamed(d, wish), `${query} -> ${d.name}`).toBe(true);
  });
  it("Rogan Josh is mutton, seafood is fish too, and paneer is dairy for somebody who is allergic", () => {
    for (const [query, wrong] of [["no mutton", /Mutton|Rogan/], ["no seafood", /Fish|Prawn|Crab/]] as const) for (const city of Object.keys(CITY_CENTRES) as City[]) for (const d of find(query, city).dishes) expect(d.name).not.toMatch(wrong);
    expect(find("allergic to paneer").leftOut).toContain("dairy");
    expect(find("no paneer").leftOut).toEqual(["paneer"]);
  });
  it.each([["no masala dosa rice", "masala dosa", "Bengaluru"], ["no gulab jamun rice", "gulab jamun", "Delhi"]] as const)("%s rules out the dish by its whole name, and the rest is a wish", (query, name, city) => {
    const r = find(query, city);
    expect(r.leftOut).toEqual([name]);
    expect(r.relaxed).toEqual([]);
    for (const d of r.dishes) expect(d.name).toMatch(/Rice/);
  });
  it.each(["no peanuts, rice and eggs", "no fish, rice and eggs", "no fish, rice, eggs", "no idli, dosa and rice eggs"])("%s: only a comma ends the no, so egg is left out, and the answer says that this was unclear", (query) => {
    const r = find(query);
    expect(r.leftOut).toContain("egg");
    expect(r.unclear).toContain("egg");
  });
  it("words for a wish do end it, and a dish name does too", () => {
    expect(find("no fish, i want rice and eggs").leftOut).toEqual(["fish"]);
    expect(find("no fish, egg biryani").leftOut).toEqual(["fish"]);
  });
  it.each(["i have an allergy, paneer biryani", "i have allergies"])("%s: which one is not known, and the answer says so", (query) => expect(find(query).unread.join()).toMatch(/^allerg/));
  it("free delivery rules nothing out, and 'mirch kam' is a wish for mild food", () => {
    expect(find("eggs free delivery").leftOut).toEqual([]);
    for (const query of ["paneer biryani mirch kam", "chicken teekha kam", "kam teekha chicken"]) {
      const r = find(query);
      expect(r.relaxed, query).toEqual([]);
      for (const d of r.dishes) expect(byId.get(d.id)).toMatchObject({ spice_level: expect.toSatisfy((n: number) => n <= 2) });
    }
  });
  it("contractions are read, so they are not reported as food that is not on the menu", () => {
    for (const query of ["you're the best, rice", "there'll be kids, rice", "they're hungry, rice"]) expect(find(query), query).toMatchObject({ relaxed: [], unread: [] });
  });
  it.each(["peanuts trigger my asthma, no thanks", "peanuts trigger my asthma", "peanuts triggered an attack last time"])("held-aside miss: %s", (query) => {
    const r = find(query, "Pune");
    expect(r.leftOut).toContain("peanut");
    for (const d of r.dishes) expect(d.allergens).not.toContain("peanut");
  });
  it("an unknown word before the food makes it unclear which kind is meant", () => {
    const rice = find("no smoked rice"), eggs = find("no smoked eggs");
    expect([rice.leftOut, rice.unclear, rice.unread]).toEqual([[], ["rice"], ["smoked"]]);
    expect([eggs.leftOut, eggs.unclear, eggs.unread]).toEqual([["egg"], ["egg"], ["smoked"]]);
    expect(find("no smoked chicken rice").unclear).toEqual(["chicken", "rice"]); // so rice is not searched for as a wish
  });
  it("lists: an 'or' or 'and' at the end counts for the whole list", () => {
    expect(find("no idli, dosa or vada").leftOut).toEqual(["idli", "dosa", "vada"]);
    expect(find("no idli, dosa and vada").leftOut).toEqual(["idli", "dosa", "vada"]);
    expect(find("no idli, dosa").leftOut).toEqual(["idli"]);
    expect(find("eggs, milk aur nuts nahi").leftOut.sort()).toEqual(["dairy", "egg", "peanut", "tree nut"]);
    expect(find("no fish, chicken, mutton please").leftOut).toEqual(["fish"]);
  });
});

describe("findings of the review", () => {
  it.each([["eggs no, rice please", "egg"], ["eggs excluded, something with rice", "egg"], ["peanuts bilkul nahi, rice", "peanut"], ["peanuts? no. rice", "peanut"], ["peanut never, rice", "peanut"], ["no thanks to peanuts, rice", "peanut"], ["biryani egg nahi", "egg"], ["egg biryani egg nahi", "egg"]])("S1 %s", (query, allergen) => {
    for (const city of Object.keys(CITY_CENTRES) as City[]) {
      const r = find(query, city);
      expect(r.leftOut).toContain(allergen);
      for (const d of r.dishes) expect(d.allergens, `${query} -> ${d.name}`).not.toContain(allergen);
    }
  });
  it.each([["no fish, i want chicken", "fish"], ["no fish, chicken", "fish"], ["no egg, only chicken", "egg"], ["i don't like fish, get me chicken", "fish"], ["no idli, dosa please", "idli"]])("M1 %s", (query, out) => {
    const wish = /dosa/.test(query) ? "dosa" : "chicken";
    const r = find(query, cityWith(wish)!);
    expect(r.leftOut).toEqual([out]);
    expect(r.dishes.length).toBeGreaterThan(0);
    for (const d of r.dishes) { expect(isNamed(d, wish), `${query} -> ${d.name}`).toBe(true); if (out === "egg") expect(d.allergens).not.toContain("egg"); }
  });
  it("M1: a wish that is only guessed from a comma is named", () => {
    expect(find("no fish, chicken").assumed).toEqual(["chicken"]);
    for (const query of ["no fish, i want chicken", "no fish and chicken", "no fish, chicken and mutton", "chicken, no fish"]) expect(find(query).assumed, query).toEqual([]);
  });
  it.each(["no peanuts, i'll have rice", "no peanuts every day", "no peanuts, low carbs", "no peanuts for my son", "not every day", "no day is complete, my son", "son day carbs ill no"])("M3 near a no, short words are not turned into foods: %s", (query) => {
    const r = find(query);
    expect(r.corrected).toEqual([]);
    expect(r.leftOut.filter((x) => x !== "peanut")).toEqual([]);
  });
  it("M3 chickpea is no chicken, and panee is paneer", () => {
    for (const query of ["chickpea", "chickpeas", "chickpea curry", "no chickpeas"]) expect(find(query).corrected, query).toEqual([]);
    const r = find("panee");
    expect(r.corrected).toEqual([{ from: "panee", to: "paneer" }]);
    for (const d of r.dishes) expect(d.name).toMatch(/Paneer/);
  });
  it.each(["constructor", "__proto__", "no constructor", "toString", "no __proto__, dosa", "hasOwnProperty valueOf"])("%s in a query is only an unknown word", (query) => {
    expect(find(query).relaxed).toContain("query");
  });
});
