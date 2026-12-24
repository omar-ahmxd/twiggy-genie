import { describe, expect, it } from "vitest";
import { suggestMeals } from "../src/weather/suggest";
import type { Weather } from "../src/weather/weather";
import { add, bengaluru, chat, DOSA, TOP, WANTS_DOSA, type Reads } from "./genie-chat";

const WEATHERS: Weather[] = ["rain", "hot", "cold", null];
const HOURS = [2, 8, 13, 17, 20].map((hour) => new Date(Date.UTC(2026, 11, 22, hour - 5, -30))); // this hour in India
const marks = (text: string) => (text.match(/\?/g) ?? []).length;

describe("the question about what to eat", () => {
  const asks: [string, string, Reads][] = [
    ["nothing to search on", "something nice", {}], ["an edit of an empty cart", "make it two", { intent: "edit_cart", quantity: 2 }],
    ["no usual yet", "the usual", { intent: "usual" }], ["an empty cart", "show my cart", { intent: "show_cart" }],
  ];
  for (const language of ["english", "hinglish"] as const) for (const [what, text, request] of asks) {
    it(`has one question mark in all, in every weather and at every hour (${what}, ${language})`, async () => {
      for (const weather of WEATHERS) for (const now of HOURS) {
        const c = await chat(bengaluru, { weather: async () => weather, now });
        const reply = await c.send(text, { ...request, language });
        const question = reply.data("question")!;
        expect(marks(`${reply.text} ${question.text}`), question.text).toBe(1);
        expect(question.chips).toHaveLength(3);
        expect(Boolean(question.credit), question.text).toBe(weather !== null);
        if (request.quantity) expect(question.quantity).toBe(2);
      }
    });
  }
  it("names the weather, and works without it", async () => {
    const rainy = await chat(bengaluru, { weather: async () => "rain" });
    expect((await rainy.send("something nice")).data("question")!.text).toMatch(/Raining in Bengaluru/);
    const broken = await chat(bengaluru, { weather: async () => { throw new Error("down"); } });
    expect((await broken.send("something nice")).data("question")!.text).not.toMatch(/Bengaluru/);
    await broken.send("mysore masala dosa", WANTS_DOSA, [add(TOP), "Added."]); // no unhandled rejection either
  });
});

it("an order, a bill and a yes never wait for the weather", async () => {
  let asked = 0;
  const c = await chat(bengaluru, { weather: () => { asked++; return new Promise(() => {}); } }); // it never answers
  expect((await c.send("mysore masala dosa", WANTS_DOSA, [add(TOP), "Added."])).data("preview")).toBeDefined();
  expect((await c.send("show my cart")).data("preview")).toBeDefined();
  await c.send("yes");
  expect(await c.orders()).toHaveLength(1);
  expect(asked).toBeGreaterThan(0); // it was started early
}, 5_000);

/** How the model reads each button. A new idea needs a line here. */
const READING: Record<string, Reads> = {
  "Masala dosa": { dish: "masala dosa" }, "Idli sambar": { dish: "idli sambar" }, Biryani: { dish: "biryani" }, "Vada pav": { dish: "vada pav" }, "Fried rice": { dish: "fried rice" }, "A fresh salad": { dish: "salad" }, Paneer: { dish: "paneer" }, Chaat: { dish: "chaat" },
  "A thali under ₹400": { dish: "thali", wish: "total=400" }, "Something under ₹150": { wish: "total=150" }, "Something under ₹200": { wish: "total=200" }, "Dinner under ₹300": { wish: "total=300" },
  "North Indian": { cuisine: "North Indian" }, "Street food": { cuisine: "Street Food" }, "Something healthy": { cuisine: "Healthy" }, "Something sweet": { cuisine: "Desserts" },
  "Something spicy": { wish: "spice=spicy" }, "Something hot and spicy": { wish: "spice=spicy" }, "Something mild": { wish: "spice=mild" },
};
const everyIdea = async () => [...new Set((await Promise.all(WEATHERS.flatMap((w) => HOURS.map((now) => suggestMeals({ city: "Bengaluru", now, language: "english", weather: async () => w }))))).flatMap((s) => s.ideas))];

describe("no button leads to a dead end", () => {
  const people = (["nonveg", "eggetarian", "veg", "jain"] as const).flatMap((diet) => [[], ["dairy"], ["gluten"], ["tree_nut", "peanut"], ["dairy", "gluten", "soy"]].map((allergens) => ({ diet, allergens })));
  it.each(people)("for $diet, allergic to $allergens", async (person) => {
    for (const idea of await everyIdea()) {
      expect(READING[idea], `how is "${idea}" read?`).toBeDefined();
      const c = await chat({ ...person, city: "Bengaluru" });
      await c.send("something nice");
      const reply = await c.send(idea, READING[idea], ["Have a look."]);
      if (reply.data("preview")) continue; // added at once
      const dishes = reply.data("options")?.dishes ?? [];
      const raise = reply.data("question")?.raise;
      expect(dishes.length > 0 || raise !== undefined, `${idea}: ${reply.text}`).toBe(true);
      // And the way on really ends in a bill.
      const next = await c.send(raise ? "yes" : "the first one", raise ? {} : { dish: dishes[0].name });
      expect(next.data("preview"), `${idea}: ${next.text}`).toBeDefined();
    }
  });
});

it("every bill is asked for with the limit on record, so the server checks it too", async () => {
  const c = await chat(bengaluru);
  await c.fill(DOSA);
  await c.send("my limit is 500", { intent: "other", wish: "total=500" });
  const calls = c.messages.at(-1)!.parts.flatMap((p) => (p.type === "data-trace" && p.data.tool === "preview_order" ? [p.data.input] : []));
  expect(calls).toEqual([{ max_total: 500 }]);
});
