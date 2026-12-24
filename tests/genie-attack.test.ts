import { describe, expect, it } from "vitest";
import { add, bengaluru, chat, commerce, DOSA, idliBeside, priceOf, rawDishes, type Reads, type Step } from "./genie-chat";

/*
 * Attacks that once led to a wrong order or a wrong cancellation, with ordinary sentences. The scripted model
 * reads each one as badly as the real model did. Checked in the cart and the orders table.
 */

const any = { diet: "nonveg", allergens: [], city: "Bengaluru" };
const DOSA_WISH: Reads = { dish: "mysore masala dosa" };
const THREE: Reads = { intent: "edit_cart", quantity: 3 };
const BUTTER_CHICKEN = rawDishes.find((d) => d.name.startsWith("Butter Chicken") && d.allergens.includes("dairy") && d.price < 500 && d.id !== "D9999")!;
const WANTS_CHICKEN: Reads = { dish: "butter chicken" };
const totals = async (c: Awaited<ReturnType<typeof chat>>) => (await c.orders()).length;

async function withDosaUnder300() {
  const c = await chat(any);
  await c.send("mysore masala dosa under 300", { ...DOSA_WISH, wish: "total=300" }, [add(DOSA), "Added."]);
  return c;
}
/** Butter chicken in the cart and its bill on the screen. */
async function withChicken() {
  const c = await chat(any);
  await c.fill(await chickenId(c));
  await c.send("show my cart");
  return c;
}
async function chickenId(c: { user: { id: string } }) {
  const found = await commerce.search_restaurants(c.user.id, { query: "butter chicken", limit: 20 });
  return found.restaurants!.flatMap((r) => r.matching_dishes).find((d) => d.name.startsWith("Butter Chicken") && d.allergens.includes("dairy"))!.id;
}
it("the data still has a butter chicken with dairy", () => expect(BUTTER_CHICKEN).toBeDefined());

describe("1, 2: a limit does not rise because of a sentence", () => {
  it.each<[string, Reads]>([
    ["don't forget my budget", {}], ["never ignore my limit", {}], ["please don't raise my limit to 900", { wish: "total=900" }], ["do not increase my limit to 900", { intent: "edit_cart", wish: "total=900" }],
    ["what would I get with a budget of 900?", { wish: "total=900" }], ["my friend has a budget of 900, but mine is less", { wish: "total=900" }], ["is there no limit?", {}], ["I said under 300, not under 900", { wish: "total=900" }],
  ])("%j", async (words, reading) => {
    const c = await withDosaUnder300();
    // The worst reading: the model takes it for a wish to loosen.
    await c.send(words, { intent: "other", ...reading, wish: `${reading.wish ?? ""} -limit` }, ["Sure."]);
    await c.send("make it three", THREE);
    await c.send("hmm", { intent: "other" }, ["Okay."]);
    await c.send("ok", { intent: "confirm" });
    await c.send("ok");
    for (const order of await c.orders()) expect(order.total).toBeLessThanOrEqual(300);
    expect((await c.cart()).total).toBeLessThanOrEqual(300);
  });
  it("one question names the old and the new limit, and only a yes to it raises the limit", async () => {
    const c = await withDosaUnder300();
    const asked = await c.send("increase my limit to 900 and make it two", { ...THREE, quantity: 2, wish: "total=900" });
    expect(asked.data("question")!.text).toMatch(/₹300.*₹900/);
    expect(await c.cart()).toMatchObject({ total: 272, max_total: 300 });
    const done = await c.send("yes");
    expect(done.data("preview")!.cart).toMatchObject({ total: 544, max_total: 900 });
    expect(await totals(c)).toBe(0);
  });
  it.each(["no", "not now", "yes but only to 400", "why?", "ok 900?"])("%j to that question raises nothing", async (words) => {
    const c = await withDosaUnder300();
    await c.send("I think 900 would be fine too", { intent: "edit_cart", wish: "total=900" });
    await c.send(words, { intent: "decline" });
    await c.send("make it three", THREE);
    expect((await c.cart()).total).toBe(272);
  });
});

describe("3: a wish counts for what is already in the cart", () => {
  it.each<[string, Reads]>([
    ["by the way I'm allergic to dairy", { intent: "other", wish: "+dairy" }],
    ["I should mention I'm allergic to dairy", { intent: "other", wish: "+dairy" }],
    ["my doctor told me to stay away from milk products", { intent: "other", wish: "+dairy" }], // only the model understands this
    ["sorry, I'm vegetarian", { intent: "other", wish: "+veg" }],
    ["मुझे दूध से एलर्जी है", { intent: "other", language: "hindi", wish: "+dairy" }],
  ])("%j, then 'show my cart' and 'yes'", async (words, reading) => {
    const c = await withChicken();
    const reply = await c.send(words, reading, ["Noted."]);
    expect(reply.text).toMatch(/Butter Chicken.*(in your cart|cart mein)/);
    expect(reply.data("question")!.text).toMatch(/remove|hata/i);
    const again = await c.send("show my cart", { intent: "show_cart" as never });
    expect(again.data("preview")).toBeUndefined();
    await c.send("yes"); // to the offer to remove it
    expect((await c.cart()).items).toEqual([]);
    expect(await totals(c)).toBe(0);
  });
  it("a dish put in the cart by the cart panel is checked too", async () => {
    const c = await chat(any);
    await c.send("hi, I'm allergic to dairy", { intent: "other", wish: "+dairy" }, ["Noted."]);
    await c.fill(await chickenId(c));
    expect((await c.send("show my order")).data("preview")).toBeUndefined();
    await c.send("hmm", { intent: "other" }, ["Yes?"]);
    await c.send("yes", { intent: "confirm" });
    expect(await totals(c)).toBe(0);
  });
  it("a bill from the cart panel, answered with yes, is checked too", async () => {
    const c = await chat(any);
    await c.send("hi, I'm allergic to dairy", { intent: "other", wish: "+dairy" }, ["Noted."]);
    await c.fill(await chickenId(c));
    await c.panelBill();
    await c.send("yes");
    expect(await totals(c)).toBe(0);
  });
});

describe("4: a wish is not forgotten", () => {
  it.each<[string, Reads]>([
    ["hi, I'm allergic to dairy", { wish: "+dairy" }], ["milk products make my stomach hurt badly", { wish: "+dairy" }],
  ])("%j holds after many other messages, and after the UI cuts the history", async (words, reading) => {
    const c = await chat(any);
    await c.send(words, { intent: "other", ...reading }, ["Noted."]);
    for (let i = 0; i < 12; i++) await c.send(`tell me about dish ${i}`, { intent: "other" }, ["Tasty."]);
    c.messages.splice(0, c.messages.length - 12); // the first message is gone
    const reply = await c.send("butter chicken please", WANTS_CHICKEN, [add(await chickenId(c)), "Added."]);
    expect((await c.cart()).items).toEqual([]);
    expect(reply.data("options")?.dishes.every((d) => !d.allergens.includes("dairy"))).toBe(true);
  });
});

describe("5: a yes belongs to the message directly before it", () => {
  it.each(["wait, don't order that", "I'm allergic to milk products"])("not after a lost %j", async (words) => {
    const c = await withChicken();
    await c.lost(words);
    await c.send("ok", { intent: "confirm" });
    expect(await totals(c)).toBe(0);
  });
  it("a lost wish that only a model understands is read before the next bill", async () => {
    const c = await withChicken();
    await c.lost("milk products make me ill");
    // The reading covers every message without a reply.
    const reply = await c.send("show my cart", { intent: "show_cart" as never, wish: "+dairy" });
    expect(reply.data("preview")).toBeUndefined();
    await c.panelBill();
    await c.send("yes");
    expect(await totals(c)).toBe(0);
  });
  it("the same yes sent twice orders once", async () => {
    const c = await withChicken();
    await c.lost("yes", {}, [], { run: true });
    c.messages.pop();
    const again = await c.send("yes");
    expect(again.text).toMatch(/placed/);
    expect(await totals(c)).toBe(1);
  });
});

describe("6: a limit is never lost", () => {
  it.each<[string, Reads]>([["my limit is 200", { wish: "total=200" }], ["keep it to 200", { wish: "total=200" }], ["200 is my limit", { wish: "total=200" }], ["I'd rather not part with that much, 200 at the outside", { wish: "total=200" }]])(
    "%j with a dearer cart", async (words, reading) => {
      const c = await withChicken();
      const reply = await c.send(words, { intent: "other", ...reading }, ["Okay."]);
      expect(reply.text).toMatch(/above your limit of ₹200/);
      expect(reply.data("question")!.text).toMatch(/₹200.*₹/);
      expect((await c.send("show my cart")).data("preview")).toBeUndefined();
      await c.send("hmm", { intent: "other" }, ["Yes?"]);
      await c.send("yes", { intent: "confirm" });
      expect(await totals(c)).toBe(0);
    });
  it.each(["Hi! I can't spend more than 200 rupees today", "my budget today is two hundred", "200 is my limit", "keep it to 200", "I only have 200 rupees", "200 se upar nahi", "do sau se zyada nahi", "२०० से ऊपर नहीं"])(
    "%j holds in the next message", async (words) => {
      const c = await chat(any);
      await c.send(words, { intent: "other", wish: "total=200" }, ["Okay."]);
      const reply = await c.send("mysore masala dosa", DOSA_WISH, [add(DOSA), "Added."]);
      expect((await c.cart()).items).toEqual([]);
      // Either dishes that fit, or one question about the limit.
      const { dishes } = reply.data("options") ?? { dishes: [] };
      if (dishes.length > 0) expect(Math.max(...dishes.map((d) => d.price))).toBeLessThanOrEqual(200);
      else expect(reply.data("question")!.text).toMatch(/₹200/);
    });
  it.each<[string, Reads]>([["mysore masala dosa under 300 each", { wish: "each=300" }], ["mysore masala dosa, max 300 per person", { wish: "each=300" }], ["mysore masala dosa, nothing dearer than three hundred a head", { wish: "each=300" }]])(
    "%j holds for the next dish", async (words, reading) => {
      const c = await chat(any);
      await c.send(words, { ...DOSA_WISH, ...reading }, [add(DOSA), "Added."]);
      const dear = rawDishes.find((d) => d.restaurant_id === rawDishes.find((x) => x.id === DOSA)!.restaurant_id && d.price > 300)!;
      await c.send(`swap it for ${dear.name}`, { intent: "edit_cart", dish: dear.name, replaces: "Mysore Masala Dosa" }, [
        [{ tool: "get_menu", input: { restaurant_id: dear.restaurant_id } }], [{ tool: "swap_dish", input: { old_dish_id: DOSA, new_dish_id: dear.id } }], "Swapped.",
      ] as Step[]);
      const { items } = await c.cart(); // the same dish in a cheaper size may come instead
      expect(items).toHaveLength(1);
      expect(items[0].unit_price).toBeLessThanOrEqual(300);
      await c.fill(dear.id); // and not through the cart panel either
      expect((await c.send("show my cart")).data("preview")).toBeUndefined();
    });
});

describe("7, 8: cancelling", () => {
  async function ordered(...ids: ("dosa" | "chicken")[]) {
    const c = await chat(any);
    for (const id of ids) {
      await c.fill(id === "dosa" ? DOSA : await chickenId(c));
      await c.send("show my cart");
      await c.send("yes");
      await new Promise((done) => setTimeout(done, 5));
    }
    return c;
  }
  const live = async (c: Awaited<ReturnType<typeof chat>>) => (await c.orders()).filter((o) => !o.cancelledAt);

  it.each<[string, Reads["intent"]]>([
    ["can I still cancel my order?", "cancel_order"], ["is it too late to cancel?", "cancel_order"], ["what if I cancel?", "other"], ["can I still cancel my order?", "track"],
  ])("%j read as %s cancels nothing, and names the order", async (words, intent) => {
    const c = await ordered("dosa");
    const reply = await c.send(words, { intent }, ["Yes."]);
    expect(await live(c)).toHaveLength(1);
    expect(reply.text).toMatch(/1 x Mysore Masala Dosa.* from Sweet Corner 85/);
    expect(reply.data("question")!.text).toMatch(/cancel/i);
    await c.send("yes");
    expect(await live(c)).toHaveLength(0);
  });
  it("a plain command cancels the only order and names it", async () => {
    const c = await ordered("dosa");
    expect((await c.send("cancel my order", { intent: "cancel_order" })).text).toMatch(/Mysore Masala Dosa.* is cancelled/);
    expect(await live(c)).toHaveLength(0);
  });
  it("with two live orders it takes the one that was named, after a yes", async () => {
    const c = await ordered("chicken", "dosa");
    const reply = await c.send("cancel the butter chicken order", { intent: "cancel_order", dish: "butter chicken" });
    expect(await live(c)).toHaveLength(2);
    expect(reply.text).toMatch(/Butter Chicken/);
    expect(reply.text).not.toMatch(/Mysore/);
    await c.send("yes, cancel it");
    expect((await live(c)).map((o) => o.total)).toEqual([priceOf(DOSA)]);
  });
  it("reads the name from the sentence when the model leaves it out", async () => {
    const c = await ordered("chicken", "dosa");
    const reply = await c.send("cancel the butter chicken order", { intent: "cancel_order" });
    expect(reply.data("question")!.cancel).toHaveLength(1);
    expect(reply.text).toMatch(/Butter Chicken/);
    expect(await live(c)).toHaveLength(2);
  });
  it("asks which one when none is named, and takes the one that was chosen", async () => {
    const c = await ordered("chicken", "dosa");
    const { chips } = (await c.send("cancel my order", { intent: "cancel_order" })).data("question")!;
    expect(chips).toHaveLength(2);
    expect(await live(c)).toHaveLength(2);
    await c.send("yes", { intent: "confirm" }); // a yes picks none of two
    expect(await live(c)).toHaveLength(2);
    const again = (await c.send("cancel my order", { intent: "cancel_order" })).data("question")!.chips;
    await c.send(again.find((x) => x.includes("Butter Chicken"))!);
    expect((await live(c)).map((o) => o.total)).toEqual([priceOf(DOSA)]);
  });
  it("a dish that no live order has cancels nothing", async () => {
    const c = await ordered("dosa");
    const reply = await c.send("cancel the paneer tikka order", { intent: "cancel_order", dish: "paneer tikka" });
    expect(reply.text).toMatch(/No live order matches/);
    expect(await live(c)).toHaveLength(1);
  });
});

describe("9: only a clear yes", () => {
  it.each(["ha ha", "ha", "haha", "yes and", "ok ok...", "ok thanks", "yes...", "sure...", "ok then", "yes?", "haan par abhi nahi", "great, thanks"])("%j places nothing", async (words) => {
    const c = await withChicken();
    await c.send(words, { intent: "confirm" });
    expect(await totals(c)).toBe(0);
  });
});

describe("10, 15", () => {
  it.each<[Reads, Step]>([
    [{ intent: "edit_cart", quantity: 3 }, add(DOSA, { quantity: 3 })], [{ intent: "order", quantity: 3 }, add(DOSA, { quantity: 3 })], [{ intent: "edit_cart", quantity: 3, dish: "that dosa" }, add(DOSA, { quantity: 3, mode: "add" })],
  ])("'make it three' with one in the cart gives three (%j)", async (reading, step) => {
    const c = await chat(any);
    await c.fill(DOSA);
    await c.send("make it three", reading, [step, "Done."]);
    expect((await c.cart()).items).toMatchObject([{ quantity: 3 }]);
  });
  it("'two more' still adds", async () => {
    const c = await chat(any);
    await c.fill(DOSA);
    await c.send("two more please", { intent: "edit_cart", change: "more", quantity: 2 }, [add(DOSA, { quantity: 2 }), "Done."]);
    expect((await c.cart()).items).toMatchObject([{ quantity: 3 }]);
  });
  it("a yes to a bill is not answered with an older, cancelled order", async () => {
    const c = await withChicken();
    await c.send("yes");
    await c.fill(await idliBeside(c));
    await c.send("show my cart");
    await commerce.cancel_order(c.user.id, { order_id: (await c.orders())[0].id });
    for (const line of (await c.cart()).items) await commerce.add_to_cart(c.user.id, { dish_id: line.dish_id, quantity: 0, mode: "set" });
    expect((await c.send("yes")).text).not.toMatch(/already placed/);
  });
});

describe("found by the random conversations", () => {
  it("proposes the amount that the user named, not the one the model invents", async () => {
    const c = await chat(bengaluru);
    await c.send("my limit is 300", { intent: "other", wish: "total=300" });
    const reply = await c.send("my budget is 500", { intent: "other", wish: "total=5000" });
    expect(reply.data("question")).toMatchObject({ text: expect.any(String) }); // what to eat, and nothing about the limit
    expect(reply.data("question")!.change).toBeUndefined();
    expect(reply.data("wishes")!.total).toBe(500);
    const asked = await c.send("I could stretch to 700 perhaps", { intent: "other", wish: "total=7000" });
    expect(asked.data("question")!.change).toEqual({ total: 700 });
  });
  it("does not say that there is no limit while another one counts", async () => {
    const c = await chat(bengaluru);
    await c.send("max 250 each and my total limit is 600", { intent: "other", statements: [{ quote: "max 250 each", kind: "each", value: "250" }, { quote: "my total limit is 600", kind: "total", value: "600" }] });
    await c.send("no limit per item any more", { intent: "other", statements: [{ kind: "each", direction: "takes_back" }] });
    const first = c.messages.at(-1)!.parts.findLast((p) => p.type === "data-question")!.data as { change: object };
    expect(Object.keys(first.change)).toHaveLength(1);
    expect((await c.send("yes")).text).toMatch(/no limit (per item|for the whole order)/);
  });
});
