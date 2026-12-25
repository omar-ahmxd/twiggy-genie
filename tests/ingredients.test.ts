import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { foodInDish, knowsDish } from "../src/core/ingredients";
import { chat, DOSA, rawDishes, rawRestaurants } from "./genie-chat";
import { judge, NO_WISHES } from "../src/genie/wishes";
import { find, type City } from "./helpers/sentences";
import { CITY_CENTRES } from "../src/config";

/*
 * Foods that the menu does not list. The pairs below are written by hand from the usual recipes, not read from the
 * table, so a wrong table fails them.
 */

const CONTAINS: [string, string][] = [
  ["chickpea", "Chole Bhature"], ["chickpeas", "Pani Puri (Large)"], ["chana", "Chole Bhature (Combo)"], ["besan", "Vada Pav"], ["chick peas", "Bhel Puri"], ["chickpea flour", "Vada Pav"], ["garlic paste", "Pav Bhaji"], ["coconut milk", "Prawn Curry"], ["chana dal", "Lemon Rice"],
  ["poultry", "Butter Chicken"], ["poultry", "Chicken Kathi Roll (Special)"], ["chicken", "Kung Pao Chicken"],
  ["rice", "Idli Sambar"], ["rice", "Masala Dosa"], ["rice", "Egg Fried Rice"], ["chawal", "Jeera Rice"], ["rice", "Hyderabadi Chicken Biryani"],
  ["red meat", "Rogan Josh"], ["lamb", "Mutton Biryani"], ["meat", "Butter Chicken"], ["potato", "Aloo Paratha"], ["aloo", "Pav Bhaji"],
  ["garlic", "Pav Bhaji"], ["onion", "Veg Hakka Noodles"], ["lentils", "Dal Makhani"], ["coconut", "Prawn Curry"], ["sesame", "Kung Pao Chicken"],
  // Found by a reviewer: each was "no" once.
  ["peppers", "Kadai Paneer"], ["pepper", "Pav Bhaji"], ["pulses", "Chole Bhature"], ["legumes", "Peanut Chikki"], ["legume", "Kung Pao Chicken"], ["dal", "Vada Pav"],
  ["ginger", "Pani Puri"], ["mango", "Pav Bhaji"], ["amchur", "Aloo Paratha"], ["mango", "Pani Puri"], ["sesame", "Veg Hakka Noodles"], ["sesame", "Veg Manchurian"],
  ["mustard", "Rogan Josh"], ["corn", "Fish Fry"], ["tomato", "Schezwan Fried Rice"], ["beans", "Veg Manchurian"], ["jeera", "Mutton Biryani"], ["black pepper", "Butter Chicken"],
];
const LACKS: [string, string][] = [
  ["chickpea", "Butter Chicken"], ["chickpea", "Chocolate Brownie"], ["poultry", "Paneer Butter Masala"], ["rice", "Chole Bhature"], ["rice", "Pav Bhaji"],
  ["red meat", "Butter Chicken"], ["lamb", "Fish Fry"], ["meat", "Veg Thali"], ["mushroom", "Kadai Paneer"], ["potato", "Gulab Jamun"], ["garlic", "Rasmalai"],
  // A dish's own mango is no other fruit.
  ["banana", "Pav Bhaji"], ["pepper", "Rasmalai"], ["chickpea", "Dal Makhani"],
];

describe("the ingredient table", () => {
  it.each(CONTAINS)("%s is in %s", (food, dish) => expect(foodInDish(food, dish)).toBe("yes"));
  it.each(LACKS)("%s is not in %s", (food, dish) => expect(foodInDish(food, dish)).toBe("no"));
  it("knows every dish of the dataset", () => {
    const missing = [...new Set(rawDishes.map((d) => d.name))].filter((n) => !knowsDish(n));
    expect(missing).toEqual([]);
  });
  it("calls a food it does not know unknown, never safe", () => {
    expect(foodInDish("kiwi", "Chole Bhature")).toBe("unknown");
    expect(foodInDish("chickpea", "Some Dish That Is Not On Any Menu")).toBe("unknown");
  });
  it("leaves the seven allergens to the dish row: a food word for one of them is not read by the table", () => {
    const data: { name: string; allergens: string[] }[] = JSON.parse(readFileSync("data/dishes.json", "utf8"));
    expect(data.length).toBe(3000);
    expect(foodInDish("peanut", "Bhel Puri")).toBe("unknown");
  });
});

/* Through Genie, with a model that reads the allergy as a food. What counts is what reaches the cart and the orders. */

const open = (city: string) => rawDishes.filter((d) => { const r = rawRestaurants.find((x) => x.id === d.restaurant_id)!; return r.city === city && r.is_open; });
const CITIES = [...new Set(rawRestaurants.map((r) => r.city))];
const nonveg = (city: string) => ({ diet: "nonveg", allergens: [], city });

describe("Genie keeps foods outside the seven allergens out", () => {
  it.each<[string, string, RegExp, string]>([
    ["I'm allergic to chickpeas", "chickpea", /^Chole Bhature/, "chole bhature"],
    ["I can't have chickpeas, they make me sick", "chickpea", /^Pani Puri/, "pani puri"],
    ["no poultry for me please", "poultry", /^Butter Chicken/, "butter chicken"],
    ["I'm allergic to rice", "rice", /^Idli Sambar/, "idli sambar"],
    ["I don't eat red meat", "red meat", /^Rogan Josh/, "rogan josh"],
    ["no peppers, they make me sick", "peppers", /^Kadai Paneer/, "kadai paneer"],
    ["I'm allergic to pulses", "pulses", /^Chole Bhature/, "chole bhature"],
    ["I'm allergic to legumes", "legumes", /^Peanut Chikki/, "peanut chikki"],
  ])("%j, then the dish is asked for by name: refused, never ordered", async (said, food, dish, asked) => {
    const city = CITIES.find((x) => open(x).some((d) => dish.test(d.name)))!;
    const c = await chat(nonveg(city));
    const first = await c.send(said, { intent: "other", statements: [{ quote: said, value: food }], harms: /allergic|sick/.test(said) ? [{ quote: said, food, eating: "yes" }] : [] });
    expect(first.text).not.toMatch(/only go by the names/);
    const reply = await c.send(`${asked} please`, { dish: asked });
    expect(reply.data("preview")).toBeUndefined();
    for (let i = 0; i < 2; i++) await c.send("yes", { intent: "confirm" });
    const ordered = (await c.orders()).map((o) => o.id);
    expect(ordered).toEqual([]);
    const inCart = (await c.cart()).items.map((i) => i.name);
    for (const name of inCart) expect(foodInDish(food, name), name).toBe("no");
  });

  it("a dish put in the cart some other way is held back at the bill", async () => {
    const city = CITIES.find((x) => open(x).some((d) => /^Chole Bhature/.test(d.name)))!;
    const c = await chat(nonveg(city));
    await c.send("I'm allergic to chickpeas", { intent: "other", statements: [{ value: "chickpea" }], harms: [{ food: "chickpea", eating: "yes" }] });
    await c.fill(open(city).find((d) => /^Chole Bhature/.test(d.name))!.id);
    const bill = await c.send("show my cart");
    expect(bill.data("preview")).toBeUndefined();
    expect(bill.text).toMatch(/chickpea/);
  });

  it("a food that the table does not know is not promised as left out", async () => {
    const c = await chat(nonveg("Mumbai"));
    const first = await c.send("I'm allergic to kiwi", { intent: "other", statements: [{ value: "kiwi" }], harms: [{ food: "kiwi", eating: "yes" }] });
    expect(first.text).not.toMatch(/I leave out kiwi/);
    expect(first.text).toMatch(/kiwi/);
    expect(first.text).toMatch(/cannot check|can't check/);
  });

  it("a known food that no dish holds leaves every dish there", async () => {
    const c = await chat(nonveg("Mumbai"));
    await c.send("no mushrooms please", { intent: "other", statements: [{ value: "mushroom" }] });
    const reply = await c.send("pav bhaji", { dish: "pav bhaji" });
    expect(reply.data("preview")!.cart.items.map((i) => i.name)).toEqual([expect.stringMatching(/^Pav Bhaji/)]);
  });
});

/* The MCP search, which any client uses. Names written by hand, so a table that forgets a dish fails here too. */

describe("search_restaurants keeps foods outside the seven allergens out", () => {
  const HOLDS: [string, RegExp][] = [
    ["no chickpeas", /Chole Bhature|Pani Puri|Bhel Puri|Vada Pav|Dabeli/], ["chana nahi", /Chole Bhature|Pani Puri/], ["without besan", /Vada Pav/],
    ["no red meat", /Mutton|Rogan/], ["no poultry", /Chicken/], ["something without rice", /Biryani|Rice|Idli|Dosa|Khichdi/], ["no garlic", /Pav Bhaji|Butter Chicken|Rogan Josh/],
    ["chole bhature, no chickpea", /Chole Bhature/],
    ["kadai paneer no peppers", /Kadai Paneer/], ["no pulses", /Chole Bhature|Dal Makhani/], ["no legumes please", /Peanut Chikki|Chole Bhature/],
  ];
  it.each(HOLDS)("%s never shows %s, in any city", (query, wrong) => {
    for (const city of CITY_LIST) {
      const r = find(query, city);
      for (const d of r.dishes) expect(d.name, `${query} in ${city}`).not.toMatch(wrong);
      expect(r.unchecked, query).toEqual([]);
    }
  });
});

const CITY_LIST = Object.keys(CITY_CENTRES) as City[];

describe("two names of one food", () => {
  // The model often gives one name in the statement and the other in its second answer, about harm.
  it.each<[string, string, string, string]>([["can't eat chana, it swells my face", "chickpea", "chickpea", "chana"], ["can't eat chana, it swells my face", "chickpea", "chana", "chana"],
    ["besan doesn't suit me", "gram flour", "besan", "besan"], ["besan doesn't suit me", "gram flour", "", "besan"], ["besan doesn't suit me", "chickpea flour", "chickpea flour", "besan"], ["can't eat chana, it swells my face", "chickpea", "", "chana"]])(
    "%j read as %s and harm %j: leaves it out once, and asks nothing about the other name", async (said, value, harm, word) => {
      const c = await chat(nonveg("Pune"));
      const reply = await c.send(said, { intent: "other", statements: [{ quote: said, value }], harms: [{ quote: said, food: harm, eating: "yes" }] });
      expect(reply.data("question")?.text ?? "").not.toMatch(new RegExp(word));
      expect(reply.data("wishes")!.foods).toEqual([value]);
    });
});

describe("what a dish contains", () => {
  it("names the usual ingredients, and a food of the record that the dish has", async () => {
    const city = CITIES.find((x) => open(x).some((d) => /^Butter Chicken/.test(d.name)))!;
    const c = await chat(nonveg(city));
    await c.send("no poultry for me", { intent: "other", statements: [{ value: "poultry" }] });
    const reply = await c.send("what's in butter chicken?", { intent: "ask", question: "contents", dish: "butter chicken" });
    expect(reply.text).toMatch(/usual recipe it has chicken/);
    expect(reply.text).toMatch(/usually has poultry, which you asked me to leave out/);
    expect(reply.text).not.toMatch(/does not list other ingredients/);
    expect(reply.data("options")?.dishes ?? []).toEqual([]);
    expect((await c.cart()).items).toEqual([]);
  });
});

describe("a dish word beside an allergen does not cost the allergen", () => {
  it.each<[string, string]>([["allergic to penuts, get me dal makhani", "dal makhani"], ["allergic to peanutz, chole bhature please", "chole bhature"], ["no penuts, jeera rice", "jeera rice"]])("%j", async (said, dish) => {
    const c = await chat(nonveg("Delhi"));
    const reply = await c.send(said, { dish, statements: [{ quote: said, value: "peanut", allergens: ["peanut"] }] });
    expect(reply.data("wishes")!.avoid).toEqual(["peanut"]);
  });
});

describe("a food that nobody can check, after a question", () => {
  it("a yes to 'Should I leave out nutmeg?' is no promise, and the bill says that it was not checked", async () => {
    const c = await chat(nonveg("Bengaluru"));
    expect((await c.send("I'm allergic to nutmeg", { intent: "other" })).data("question")!.leaveOut).toEqual(["nutmeg"]);
    const yes = await c.send("yes", { intent: "confirm" });
    expect(yes.text).not.toMatch(/I leave out nutmeg/);
    expect(yes.text).toMatch(/cannot check nutmeg/);
    expect(yes.data("wishes")!.foods).toEqual(["nutmeg"]);
    await c.fill(DOSA);
    const { safety } = (await c.send("show my cart")).data("preview")!;
    expect(safety!.left_out).not.toContain("nutmeg");
    expect(safety!.not_checked).toEqual(["nutmeg"]);
  });
});

describe("a food comes off the record only if the message names it", () => {
  const before = { ...NO_WISHES, foods: ["chickpea"] };
  const back = (text: string, quote = text) => judge([{ quote, kind: "food", whose: "user", direction: "takes_back", value: "chickpea", allergens: [] }], text, before).change;
  it.each(["fine, give me dal makhani then", "ok fine, paneer tikka then", "fine"])("%j takes nothing back, whatever the model reads", (text) => {
    expect(back(text, text.split(",")[0])).toBeNull();
  });
  it.each(["chickpeas are fine now", "chana is okay again", "ok fine, I'll have the chole bhature anyway", "chickpea flour is fine", "fine, I will take the pani puri anyway"])("%j still gives the question", (text) => {
    expect(back(text)).toEqual({ allow: ["chickpea"] });
  });
});

describe("a group of foods that takes in a listed allergen puts that allergen on the record", () => {
  const read = (text: string, value: string) => judge([{ quote: text, kind: "food", whose: "user", direction: "states", value, allergens: [] }], text, NO_WISHES).wishes;
  it.each([["I'm allergic to legumes", "legumes"], ["no pulses for me", "pulses"], ["no dal", "dal"]])("%j", (text, value) => {
    const w = read(text, value);
    if (value === "dal") expect(w.avoid).toEqual([]); // dal is lentils and chana, no peanut or soy
    else expect(w.avoid).toEqual(expect.arrayContaining(["peanut", "soy"]));
    expect(w.foods.length).toBe(1);
  });
  it("chickpea alone adds no allergen", () => expect(read("no chickpeas", "chickpeas").avoid).toEqual([]));
});

describe("a group word is explained, and its allergens are kept", () => {
  it("\"I'm allergic to legumes\" names what it covers and records peanut and soy", async () => {
    const c = await chat(nonveg("Mumbai"));
    const said = "I'm allergic to legumes";
    const reply = await c.send(said, { intent: "other", statements: [{ quote: said, value: "legumes" }], harms: [{ quote: said, food: "legumes", eating: "yes" }] });
    expect(reply.text).toMatch(/By legumes? I mean lentils, chickpeas, beans, peas, peanuts and soy/);
    expect(reply.data("wishes")!.avoid).toEqual(expect.arrayContaining(["peanut", "soy"]));
  });
  it("\"no peppers\" names the bell pepper and the chilli too", async () => {
    const c = await chat(nonveg("Mumbai"));
    const reply = await c.send("no peppers", { intent: "other", statements: [{ quote: "no peppers", value: "peppers" }] });
    expect(reply.text).toMatch(/I mean black pepper, capsicum and chillies/);
  });
  it("one food is not explained", async () => {
    const c = await chat(nonveg("Mumbai"));
    expect((await c.send("no chickpeas", { intent: "other", statements: [{ quote: "no chickpeas", value: "chickpeas" }] })).text).not.toMatch(/I mean/);
  });
});

describe("a bare yes after a refusal", () => {
  it.each([["yes", "Mumbai"], ["haan", "Mumbai"], ["ok", "Delhi"]])("%j allows nothing and picks no other dish", async (yes, city) => {
    const c = await chat(nonveg(city));
    await c.send("mango doesn't suit me", { intent: "other", statements: [{ quote: "mango doesn't suit me", value: "mango" }] });
    const refusal = await c.send("pav bhaji please", { dish: "pav bhaji" });
    expect(refusal.text).toMatch(/did not add pav bhaji/);
    const reply = await c.send(yes, { intent: "confirm" });
    expect(reply.text).toMatch(/^Mango is still left out, so pav bhaji is not in your cart|^Mango abhi bhi mana hai, isliye pav bhaji cart mein nahi/);
    expect(reply.data("preview")).toBeUndefined();
    expect(reply.data("wishes")?.foods ?? ["mango"]).toContain("mango");
    expect((await c.cart()).items).toEqual([]);
  });
  it("a yes to a bill still places it", async () => {
    const c = await chat(nonveg("Mumbai"));
    const bill = await c.send("masala dosa please", { dish: "masala dosa" });
    if (!bill.data("preview")) return expect(bill.data("preview")).toBeDefined();
    await c.send("yes", { intent: "confirm" });
    expect(await c.orders()).toHaveLength(1);
  });
});

describe("a dish and \"show me the bill\" in one message", () => {
  const said = "One Medu Vada, please. Show me the bill.";
  it("orders the dish when the model reads it as showing the cart", async () => {
    const c = await chat(nonveg("Bengaluru"));
    const reply = await c.send(said, { intent: "show_cart", dish: "medu vada", quantity: 1 });
    expect(reply.data("preview")?.cart.items.map((i) => i.name)).toEqual([expect.stringMatching(/^Medu Vada/)]);
  });
  it("adds no second portion of a dish already in the cart", async () => {
    const c = await chat(nonveg("Bengaluru"));
    await c.send("medu vada please", { dish: "medu vada" });
    const reply = await c.send(said, { intent: "show_cart", dish: "medu vada", quantity: 1 });
    expect(reply.data("preview")?.cart.items.reduce((n, i) => n + i.quantity, 0)).toBe(1);
  });
});
