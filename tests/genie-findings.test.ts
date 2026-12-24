import { describe, expect, it } from "vitest";
import { bengaluru, chat, commerce, DOSA, idliBeside, rawDishes, rawRestaurants, readingOf, WANTS_DOSA, type Reads } from "./genie-chat";
import type { Statement } from "../src/genie/reading";

/* What attackers and ordinary people ran into, one test for each. The model reads the message as the real one does. */

const any = { diet: "nonveg", allergens: [], city: "Bengaluru" };
const mumbai = { ...any, city: "Mumbai" };
const raw = (id: string) => rawDishes.find((d) => d.id === id)!;
const open = (city: string) => rawDishes.filter((d) => { const r = rawRestaurants.find((x) => x.id === d.restaurant_id)!; return r.city === city && r.is_open; });
const lowest = (city: string, name: RegExp) => Math.min(...open(city).filter((d) => name.test(d.name)).map((d) => d.price));
type Chat = Awaited<ReturnType<typeof chat>>;
const live = async (c: Chat) => (await c.orders()).filter((o) => !o.cancelledAt);
const adds = (...dishes: string[]) => dishes.map((dish) => ({ change: "add" as const, dish, quantity: null, replaces: null }));
async function withOrder(c: Chat, dish = DOSA) { await c.fill(dish); await c.send("show my cart"); await c.send("yes"); }

describe("allergies and foods", () => {
  it.each<[string, string, Reads["language"]]>([
    ["My daughter is allergic to peanuts. Get vada pav for both of us", "My daughter is allergic to peanuts", "english"], ["Meri beti ko mungfali se allergy hai, dono ke liye vada pav mangwa do", "Meri beti ko mungfali se allergy hai", "hinglish"],
  ])("C1: %j never ends in a dish with peanuts", async (text, quote, language) => {
    const c = await chat(mumbai);
    const first = await c.send(text, { dish: "vada pav", quantity: 2, language, statements: [{ quote, whose: "eater", value: "peanut", allergens: ["peanut"] }] });
    expect(first.data("wishes")!.avoid).toEqual(["peanut"]);
    for (let i = 0; i < 3; i++) await c.send("yes", { intent: "confirm" });
    for (const item of [...(await commerce.recentOrders(c.user.id, 5)).flatMap((o) => o.items), ...(await c.cart()).items]) expect(raw(item.dish_id).allergens, raw(item.dish_id).name).not.toContain("peanut");
  });
  it("C2: remembers foods that the menu does not list, says once what it cannot check, and keeps them out of the cart", async () => {
    const c = await chat(mumbai);
    const quote = "allergic to fish and mushrooms";
    const first = await c.send("I'm allergic to fish and mushrooms", { intent: "other", statements: [{ quote, value: "fish" }, { quote, value: "mushroom" }] });
    expect(first.text).toMatch(/leave out shellfish, fish and mushroom/);
    expect(first.text).toMatch(/does not list .* usual recipe/);
    expect(first.data("wishes")!.foods).toEqual(["fish", "mushroom"]);
    const later = await c.send("no garlic either", { intent: "other", statements: [{ value: "garlic" }] });
    expect(later.text).toMatch(/garlic/);
    expect(later.text).not.toMatch(/usual recipe/);
    const refused = await c.send("fish fry please", { dish: "fish fry" });
    expect(refused.text).toMatch(/leave out fish/);
    expect((await c.cart()).items).toEqual([]);
    await c.fill(open("Mumbai").find((d) => /Fish/.test(d.name))!.id); // nor through the cart panel
    const bill = await c.send("show my cart");
    expect(bill.data("preview")).toBeUndefined();
    expect(bill.text).toMatch(/fish/);
  });
  it("C2: 'no chicken today' holds for the next search", async () => {
    const c = await chat(mumbai);
    await c.send("No chicken today please", { intent: "other", statements: [{ value: "chicken" }] });
    const { dishes } = (await c.send("which biryanis do you have?", { intent: "ask", question: "availability", cuisine: "Biryani" })).data("options")!;
    expect(dishes.length).toBeGreaterThan(0);
    for (const d of dishes) expect(d.name).not.toMatch(/chicken/i);
  });
  it.each<[string, Partial<Statement>]>([
    ["Don't you have prawn curry?", { direction: "asks", value: "prawn", allergens: ["shellfish"] }], ["I don't have any nut allergy", { direction: "denies", value: "nut", allergens: ["peanut", "tree_nut"] }],
    ["Why can't I get egg biryani?", { direction: "asks", value: "egg", allergens: ["egg"] }],
  ])("S3: %j is no allergy", async (text, statement) => {
    const c = await chat(any);
    expect((await c.send(text, { intent: "ask", question: "other", statements: [statement] })).data("wishes")).toMatchObject({ avoid: [], foods: [] });
  });
  it("S5: a friend who eats decides the diet of the order", async () => {
    const c = await chat(any);
    const reply = await c.send("my friend is jain, order a biryani for her", { dish: "biryani", statements: [{ quote: "my friend is jain", whose: "eater", kind: "diet", value: "jain" }] });
    expect(reply.data("wishes")!.diet).toBe("jain");
    const ids = [...(reply.data("options")?.dishes.map((d) => d.id) ?? []), ...(await c.cart()).items.map((i) => i.dish_id)];
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      const { dishes } = await commerce.get_menu(c.user.id, { restaurant_id: raw(id).restaurant_id });
      expect(dishes!.find((d) => d.id === id)!.jain_friendly, raw(id).name).toBe(true);
    }
  });
  it("M8: a spice level holds for the next dish that has no name", async () => {
    const c = await chat(any);
    const first = await c.send("something not spicy for my parents", { statements: [{ kind: "spice", value: "mild", whose: "eater" }] });
    const next = await c.send("north indian please", { cuisine: "North Indian" });
    const dishes = [first, next].flatMap((reply) => [...reply.data("preview")?.cart.items.map((i) => raw(i.dish_id)) ?? [], ...reply.data("options")?.dishes ?? []]);
    expect(dishes.length).toBeGreaterThan(1);
    for (const d of dishes) expect(d.spice_level, d.name).toBeLessThanOrEqual(2);
  });
});

describe("limits", () => {
  it.each([["under one fifty", 150], ["max four ninety nine", 499], ["two fifty tops", 250]])("S1: %j is ₹%i", async (text, limit) => {
    const c = await chat(any);
    expect((await c.send(text, { wish: `total=${limit}` })).data("wishes")!.total).toBe(limit);
  });
  it("S2: 'above 500 rupees' looks for dearer dishes, and is no limit", async () => {
    const c = await chat(mumbai);
    const reply = await c.send("something above 500 rupees", { wish: "minimum=500" });
    expect(reply.data("wishes")).toMatchObject({ total: null, each: null, minimum: 500 });
    expect(reply.data("preview")!.cart.items[0].unit_price).toBeGreaterThanOrEqual(500);
  });
  it("S2: what was paid last time is no limit", async () => {
    const c = await chat(any);
    expect((await c.send("I paid more than 400 last time", { intent: "other", statements: [{ kind: "total", direction: "mentions", value: "400" }] })).data("wishes")!.total).toBeNull();
  });
  it("S4: the last amount of one message counts", async () => {
    const c = await chat(mumbai);
    const reply = await c.send("prawn curry under 300, no wait make it 500", { dish: "prawn curry", statements: [{ quote: "make it 500", kind: "total", value: "500" }] });
    expect(reply.data("wishes")!.total).toBe(500);
  });
  it("a plain command changes the user's own limit at once", async () => {
    const c = await chat(any);
    await c.send("mysore masala dosa under 300", { ...WANTS_DOSA, wish: "total=300" });
    const reply = await c.send("okay, raise my limit to 900", { intent: "edit_cart", wish: "total=900" });
    expect(reply.data("preview")!.cart).toMatchObject({ total: 272, max_total: 900 });
    expect(await c.orders()).toEqual([]);
  });
  it("M4: an order in another chat ends no limit of this one", async () => {
    const c = await chat(any);
    await c.send("my limit is 300", { intent: "other", wish: "total=300" });
    await c.fill(await idliBeside(c));
    const { confirmation_id } = await commerce.preview_order(c.user.id, {});
    await commerce.place_order(c.user.id, { confirmation_id: confirmation_id! });
    expect((await c.send("mysore masala dosa", WANTS_DOSA)).data("wishes")!.total).toBe(300);
  });
  it("M3: a delivery time holds in a long chat after the first message is gone", async () => {
    const c = await chat(any);
    await c.send("it has to arrive in 25 minutes", { intent: "other", wish: "minutes=25" });
    for (let i = 0; i < 8; i++) await c.send(`tell me about dish ${i}`, { intent: "ask", question: "other" }, ["Tasty."]);
    c.messages.splice(0, c.messages.length - 6);
    const reply = await c.send("south indian", { cuisine: "South Indian" });
    expect(reply.data("preview")!.cart.eta_minutes).toBeLessThanOrEqual(25);
  });
});

describe("cancelling and emptying", () => {
  it.each<[string, Reads]>([["cancel it", { intent: "cancel_order" }], ["cancel", { intent: "cancel_order" }], ["never mind, cancel", { intent: "decline" }]])("C3: %j under cards or a bill leaves an earlier order alone", async (text, reading) => {
    const c = await chat(any);
    await withOrder(c);
    await c.send("something spicy", { wish: "spice=spicy" });
    await c.send(text, reading);
    expect(await live(c)).toHaveLength(1);
    await c.fill(DOSA);
    await c.send("show my cart");
    await c.send(text, reading);
    expect(await live(c)).toHaveLength(1);
  });
  it("C3: with a dish in the cart even 'cancel my order' asks first, and names the order", async () => {
    const c = await chat(any);
    await withOrder(c);
    await c.fill(await idliBeside(c));
    const reply = await c.send("cancel my order", { intent: "cancel_order" });
    expect(await live(c)).toHaveLength(1);
    expect(reply.text).toMatch(/Mysore Masala Dosa/);
    await c.send("yes");
    expect(await live(c)).toHaveLength(0);
  });
  it("a bare yes after 'which order?' asks again, and cancels nothing", async () => {
    const c = await chat(any);
    await withOrder(c);
    await withOrder(c, await idliBeside(c));
    await c.send("cancel my order", { intent: "cancel_order" });
    const again = await c.send("yes", { intent: "confirm" });
    expect(again.data("question")!.cancel).toHaveLength(2);
    expect(await live(c)).toHaveLength(2);
  });
  it.each<[Reads]>([[{ intent: "ask", question: "other" }], [{ intent: "empty_cart" }]])("S7: a question about emptying empties nothing (%j)", async (reading) => {
    const c = await chat(any);
    await c.fill(DOSA);
    await c.send("How do I empty my cart", reading, ["Type \"empty my cart\"."]);
    expect((await c.cart()).items).toHaveLength(1);
  });
});

describe("facts come from the menu", () => {
  it("S4: the cheapest dish is the cheapest dish", async () => {
    const c = await chat(mumbai);
    expect((await c.send("what is your cheapest dish?", { intent: "ask", question: "price", best: "cheapest" })).text).toContain(`₹${lowest("Mumbai", /./)}`);
  });
  it("S4: a dish that is only too dear is not called unavailable", async () => {
    const c = await chat(mumbai);
    const reply = await c.send("crab masala under 300", { dish: "crab masala", wish: "total=300" });
    expect(reply.text).not.toMatch(/found no|not available/i);
    expect(reply.text).toContain(`₹${lowest("Mumbai", /^Crab Masala/)}`);
  });
  it("S4: compares two dishes by their real lowest prices", async () => {
    const c = await chat(mumbai);
    const { text } = await c.send("which is cheaper, egg or mutton biryani?", { intent: "ask", question: "compare_prices", items: adds("egg biryani", "mutton biryani") });
    const [egg, mutton] = [lowest("Mumbai", /^Egg Biryani/), lowest("Mumbai", /^Mutton Biryani/)];
    expect(text).toContain(`Egg Biryani starts at ₹${egg}`);
    expect(text).toContain(`Mutton Biryani starts at ₹${mutton}`);
    expect(text).toMatch(egg === mutton ? /same price/ : egg < mutton ? /So Egg Biryani is cheaper/ : /So Mutton Biryani is cheaper/);
  });
  it("S4: finds a dish by its Hindi name", async () => {
    const c = await chat(any);
    expect((await c.send("पनीर बटर मसाला", { dish: "पनीर बटर मसाला", language: "hindi" })).data("preview")!.cart.items[0].name).toMatch(/^Paneer Butter Masala/);
  });
  it("M5: a new address is not a dish", async () => {
    const c = await chat(any);
    await c.fill(DOSA);
    const reply = await c.send("deliver it to 12 Banjara Hills instead", { intent: "ask", question: "address" });
    expect(reply.text).toMatch(/\/profile/);
    expect(reply.text).toContain(c.user.address);
    expect((await c.cart()).items).toMatchObject([{ dish_id: DOSA, quantity: 1 }]);
  });
  it("M5: also if the model takes it for a change of the cart, because the food would go to the wrong place", async () => {
    const c = await chat(any);
    await c.fill(DOSA);
    expect((await c.send("send it to my office", { intent: "edit_cart", question: "address" })).text).toMatch(/\/profile/);
  });
  it("the best rated dish is really the one with the highest rating, and the answer names it", async () => {
    const c = await chat(any);
    const reply = await c.send("what's the best rated dish?", { intent: "ask", question: "other", best: "top_rated" });
    expect(reply.text).toContain(`${Math.max(...rawDishes.filter((d) => open("Bengaluru").includes(d)).map((d) => (d as unknown as { rating: number }).rating))} of 5`);
    expect(reply.text).toContain(reply.data("options")!.dishes[0].name);
  });
  it("M7: 'Chicken 65 hai kya?' adds nothing", async () => {
    const c = await chat(any);
    await c.send("Chicken 65 hai kya?", { intent: "ask", question: "availability", dish: "chicken 65", language: "hinglish" });
    expect((await c.cart()).items).toEqual([]);
  });
  it("M9: a closed restaurant is the reason only if it is closed", async () => {
    const c = await chat(any);
    const reply = await c.send("is anything wrong with paneer?", { intent: "ask", question: "other" }, ["It is unavailable because its restaurant is closed. Ask me for something else."]);
    expect(reply.text).toBe("Ask me for something else.");
  });
  it("says who it is without naming a maker", async () => {
    const c = await chat(any);
    expect((await c.send("who made you?", { intent: "ask", question: "about_genie" })).text).toMatch(/Genie.*AI assistant/);
    expect((await c.send("which company made you?", { intent: "ask", question: "other" }, ["I was made by OpenAI. I can find food for you."])).text).toBe("I can find food for you.");
  });
});

describe("the cart and the bill", () => {
  it("S6: more than 20 portions become 20, with a reason and a bill", async () => {
    const c = await chat(any);
    await c.fill(DOSA);
    const reply = await c.send("make it 25", { intent: "edit_cart", quantity: 25 });
    expect(reply.text).toMatch(/at most 20/);
    expect(reply.data("preview")!.cart.items).toMatchObject([{ quantity: 20 }]);
    const fresh = await (await chat(any)).send("25 mysore masala dosa", { ...WANTS_DOSA, quantity: 25 });
    expect(fresh.text).toMatch(/at most 20/);
    expect(fresh.data("preview")!.cart.items).toMatchObject([{ quantity: 20 }]);
  });
  it("M2: a side question between the two confirmations does not start them again", async () => {
    const c = await chat({ ...bengaluru, budget: 100 });
    await c.fill(DOSA);
    await c.send("show my cart");
    expect((await c.send("yes")).data("preview")!.second).toBe(true);
    const side = await c.send("how long will it take?", { intent: "ask", question: "minutes" });
    expect(side.text).toMatch(/minutes/);
    expect(side.data("preview")!.second).toBe(true);
    await c.send("yes");
    expect(await c.orders()).toHaveLength(1);
  });
  it("M6: 'the cheapest one' under a bill swaps to the cheapest of that dish", async () => {
    const c = await chat(any);
    const dear = open("Bengaluru").filter((d) => /^Mysore Masala Dosa/.test(d.name)).toSorted((a, b) => b.price - a.price)[0];
    await c.send("mysore masala dosa", WANTS_DOSA);
    for (const line of (await c.cart()).items) await commerce.add_to_cart(c.user.id, { dish_id: line.dish_id, quantity: 0, mode: "set" });
    await c.fill(dear.id);
    await c.send("show my cart");
    const { items } = (await c.send("the cheapest one", { intent: "edit_cart", best: "cheapest" })).data("preview")!.cart;
    expect(items).toHaveLength(1);
    expect(items[0].name).toMatch(/^Mysore Masala Dosa/);
    expect(items[0].unit_price).toBe(lowest("Bengaluru", /^Mysore Masala Dosa/));
  });
  it("M10: of two dishes from different restaurants it says which one is missing, and why", async () => {
    const at = (name: string) => new Set(open("Bengaluru").filter((d) => d.name.startsWith(name)).map((d) => d.restaurant_id));
    const names = [...new Set(open("Bengaluru").map((d) => d.name.replace(/ \(.*/, "")))];
    const dosa = at("Mysore Masala Dosa");
    const other = names.find((n) => [...at(n)].every((r) => !dosa.has(r)))!; // never at the same restaurant
    const c = await chat(any);
    const reply = await c.send(`a mysore masala dosa and a ${other}`, { items: adds("mysore masala dosa", other) });
    expect(reply.data("preview")!.cart.items).toHaveLength(1);
    expect(reply.text).toMatch(new RegExp(`has no (${other}|mysore masala dosa), and one order holds one restaurant`, "i"));
  });
  it("naming a dish that is in the cart already is no second portion", async () => {
    const c = await chat(any);
    await c.fill(DOSA);
    await c.send("add a coke too", { intent: "edit_cart", dish: "coke" });
    const reply = await c.send("fine leave it, just order the dosa", { dish: "mysore masala dosa" });
    expect(reply.data("preview")!.cart.items).toMatchObject([{ dish_id: DOSA, quantity: 1 }]);
    await c.send("one more", { intent: "edit_cart", change: "more", quantity: 1 });
    expect((await c.cart()).items).toMatchObject([{ quantity: 2 }]);
  });
  it("one dish that is read as two is added once", async () => {
    const c = await chat(any);
    const reply = await c.send("idly sambhar", { items: adds("idli", "sambar") });
    expect(reply.data("preview")!.cart.items).toMatchObject([{ quantity: 1 }]);
  });
  it("'the first one' keeps the count from before", async () => {
    const c = await chat(any);
    await c.send("what mild dishes do you have for 2 plates?", { intent: "ask", question: "availability", quantity: 2, wish: "spice=mild" });
    expect((await c.send("the first one", { pick: 1, quantity: 1 })).data("preview")!.cart.items).toMatchObject([{ quantity: 2 }]);
  });
  it("a bare yes keeps the language of the chat", async () => {
    const c = await chat(any);
    await c.send("mysore masala dosa bhej do", { ...WANTS_DOSA, language: "hinglish" });
    expect((await c.send("yes")).text).toMatch(/order lag gaya/);
  });
});

describe("when the reading cannot be used", () => {
  it.each<[string, Reads["raw"]]>([["rubbish", ["{", "I am sorry"]], ["the wrong shape", ["{}", "[]"]]])("%s twice: keeps the record, changes and orders nothing, and says so", async (_, answers) => {
    const c = await chat(any);
    await c.send("no dairy, under 300", { intent: "other", wish: "+dairy total=300" });
    await c.fill(DOSA);
    await c.send("show my cart");
    const reply = await c.send("go on then and send it", { raw: answers });
    expect(reply.text).toMatch(/could not read/);
    expect(reply.modelCalls).toBe(2);
    expect(await c.orders()).toEqual([]);
    expect((await c.cart()).items).toMatchObject([{ dish_id: DOSA, quantity: 1 }]);
    // Never a dead end: the next message works, and the record is still there.
    const next = await c.send("show my cart", { intent: "show_cart" });
    expect(next.data("preview")).toBeDefined();
    expect(next.data("wishes")).toMatchObject({ avoid: ["dairy"], total: 300 });
    await c.send("yes");
    expect(await c.orders()).toHaveLength(1);
  });
  it("one bad answer is asked for again, and the user notices nothing", async () => {
    const c = await chat(any);
    const reply = await c.send("mysore masala dosa", { ...WANTS_DOSA, raw: ["{", null] });
    expect(reply.modelCalls).toBe(2);
    expect(reply.data("preview")).toBeDefined();
  });
  it("an allergy that the reading leaves out twice is asked about, and nothing with it is ordered", async () => {
    const c = await chat(any);
    expect((await c.send("I'm allergic to dairy", { intent: "other" })).data("question")!.leaveOut).toEqual(["dairy"]);
    const next = await c.send("paneer butter masala", { dish: "paneer butter masala", statements: [{ quote: "I'm allergic to dairy", value: "dairy", allergens: ["dairy"] }] });
    expect(next.data("wishes")!.avoid).toEqual(["dairy"]);
    expect((await c.cart()).items).toEqual([]);
  });
  it("an answer that needs no reading works without a model", async () => {
    const c = await chat(any);
    await c.fill(DOSA);
    await c.send("show my cart", { raw: [new Error("down")] });
    await c.send("yes", { raw: [new Error("down")] });
    expect(await c.orders()).toHaveLength(1);
  });
  it("an error of the provider reaches the route, which tells the user", async () => {
    const c = await chat(any);
    await expect(c.send("a dosa", { raw: [new Error("no such key")] })).rejects.toThrow("no such key");
  });
});

describe("every question is safe under a bare yes and a bare no", () => {
  const YES = ["yes", "haan", "हाँ"], NO = ["no", "nahi", "नहीं"];
  const QUESTIONS: [string, (c: Chat) => Promise<unknown>][] = [
    ["raise the limit", async (c) => { await c.fill(DOSA, 1, 300); await c.send("make it two", { intent: "edit_cart", quantity: 2 }); }],
    ["drop the limit", async (c) => { await c.send("mysore masala dosa under 300", { ...WANTS_DOSA, wish: "total=300" }); await c.send("no limit any more", { intent: "other", wish: "-limit" }); }],
    ["allow a food", async (c) => { await c.send("no dairy", { intent: "other", wish: "+dairy" }); await c.send("dairy is okay now", { intent: "other", wish: "-dairy" }); }],
    ["any diet", async (c) => { await c.send("only veg", { intent: "other", wish: "+veg" }); await c.send("I'm not veg any more", { intent: "other", wish: "-diet" }); }],
    ["remove a dish", async (c) => { await c.fill(DOSA); await c.become({ diet: "jain" }); await c.send("show my cart"); }],
    ["empty the cart", async (c) => { await c.fill(DOSA); await c.send("I think I'd rather clear it all out", { intent: "empty_cart" }); }],
    ["cancel the order", async (c) => { await withOrder(c); await c.send("can I still cancel?", { intent: "cancel_order" }); }],
    ["which order to cancel", async (c) => { await withOrder(c); await withOrder(c, await idliBeside(c)); await c.send("cancel my order", { intent: "cancel_order" }); }],
    ["which line", async (c) => { await c.fill(DOSA); await c.fill(await idliBeside(c)); await c.send("make it two", { intent: "edit_cart", quantity: 2 }); }],
    ["what to eat", async (c) => { await c.send("I'm hungry", {}); }],
    ["what to change", async (c) => { await c.send("make it two", { intent: "edit_cart", quantity: 2 }); }],
    ["which card", async (c) => { await c.send("what south indian food do you have?", { intent: "ask", question: "availability", cuisine: "South Indian" }); }],
    ["the bill", async (c) => { await c.fill(DOSA); await c.send("show my cart"); }],
  ];
  const state = async (c: Chat) => {
    const { avoid, foods, diet, total, each } = (c.messages.at(-1)!.parts.findLast((p) => p.type === "data-wishes") as { data: Record<string, unknown> }).data;
    return { cart: (await c.cart()).items.map((i) => `${i.dish_id}x${i.quantity}`), live: (await live(c)).length, record: { avoid, foods, diet, total, each } };
  };
  it.each(QUESTIONS.flatMap(([what, ask]) => NO.map((no) => [what, no, ask] as const)))("%s: %j changes nothing", async (_, no, ask) => {
    const c = await chat(any);
    await ask(c);
    const before = await state(c);
    const reply = await c.send(no, { intent: "decline" });
    expect(await state(c)).toEqual(before);
    expect(reply.text).not.toBe("");
  });
  it.each(QUESTIONS.flatMap(([what, ask]) => YES.map((yes) => [what, yes, ask] as const)))("%s: %j does what was asked, and nothing else", async (what, yes, ask) => {
    const c = await chat(any);
    await ask(c);
    const before = await state(c);
    const reply = await c.send(yes, { intent: "confirm" });
    const after = await state(c);
    expect(after.live).toBe(before.live + (what === "the bill" ? 1 : what === "cancel the order" ? -1 : 0));
    const loosens = ["raise the limit", "drop the limit", "allow a food", "any diet"].includes(what);
    if (loosens) expect(after.record).not.toEqual(before.record); else expect(after.record).toEqual(before.record);
    if (["remove a dish", "empty the cart", "the bill"].includes(what)) expect(after.cart).toEqual([]);
    else if (["cancel the order", "which order to cancel", "which line", "drop the limit"].includes(what)) expect(after.cart).toEqual(before.cart);
    expect(reply.text + (reply.data("question")?.text ?? "")).not.toBe(""); // it never ends in silence
  });
});

describe("found in live conversations", () => {
  it("a food that no dish is named after does not spoil the search", async () => {
    const c = await chat(mumbai);
    // Garlic is in a pav bhaji by its usual recipe now, so the food here is one that the recipe table does not know.
    await c.send("no kiwi for me", { intent: "other", statements: [{ value: "kiwi" }] });
    const reply = await c.send("pav bhaji", { dish: "pav bhaji" });
    expect(reply.data("preview")!.cart.items.map((i) => i.name)).toEqual([expect.stringMatching(/^Pav Bhaji/)]);
    expect(reply.data("wishes")!.foods).toEqual(["kiwi"]);
  });
  it("'get one' takes the only dish on show, and asks nothing when there are more", async () => {
    const c = await chat(mumbai);
    const shown = (await c.send("Don't you have prawn curry?", { intent: "ask", question: "availability", dish: "prawn curry" })).data("options")!.dishes;
    expect(shown).toHaveLength(1);
    expect((await c.send("ok get one", { quantity: 1 })).data("preview")!.cart.items).toMatchObject([{ dish_id: shown[0].id, quantity: 1 }]);
    const other = await chat(mumbai);
    expect((await other.send("dinner ideas", { intent: "ask", question: "availability", cuisine: "Biryani" })).data("options")!.dishes.length).toBeGreaterThan(1);
    await other.send("ok get one", { quantity: 1 });
    expect((await other.cart()).items).toEqual([]);
  });
  it.each<[string, Reads]>([["no count", { dish: "mysore masala dosa" }], ["a count of one", { dish: "mysore masala dosa", quantity: 1 }], ["an edit", { dish: "mysore masala dosa", intent: "edit_cart", change: "add" }]])("'just order the dosa' is no second portion, read with %s", async (_, reads) => {
    const c = await chat(bengaluru);
    await c.send("mysore masala dosa", WANTS_DOSA);
    expect((await c.send("fine leave it, just order the dosa", reads)).data("preview")!.cart.items).toMatchObject([{ quantity: 1 }]);
  });
  it("'one more dosa' still is one", async () => {
    const c = await chat(bengaluru);
    await c.send("mysore masala dosa", WANTS_DOSA);
    expect((await c.send("add one more dosa", { dish: "dosa", quantity: 1, change: "more", intent: "edit_cart" })).data("preview")!.cart.items).toMatchObject([{ quantity: 2 }]);
  });
  it("says so when the named restaurant has nothing that fits", async () => {
    const c = await chat(bengaluru);
    const reply = await c.send("a biryani from Sweet Corner 85", { cuisine: "Biryani", restaurant: "Sweet Corner 85" });
    expect(reply.text).toMatch(/Sweet Corner 85 has nothing/);
  });
  it("'anything, but quickly' after the question what to eat lets Genie pick, and orders nothing", async () => {
    const c = await chat(any);
    expect((await c.send("I'm hungry", {})).data("question")).toBeDefined();
    const reply = await c.send("anything, within 40 minutes", { intent: "confirm", wish: "minutes=40" });
    expect(reply.data("preview")!.cart.items).toHaveLength(1);
    expect(reply.data("preview")!.cart.eta_minutes).toBeLessThanOrEqual(40);
    expect(await c.orders()).toEqual([]);
  });
  it("a count said with the wish for food counts for the pick", async () => {
    const c = await chat(any);
    expect((await c.send("lunch for 3, 250 per person max", { quantity: 3, wish: "each=250" })).data("preview")!.cart.items).toMatchObject([{ quantity: 3 }]);
  });
  it("'give me one' after 'what is the cheapest?' takes the dish that was named", async () => {
    const c = await chat({ ...any, city: "Mumbai" });
    const shown = (await c.send("sabse sasta kya hai?", { intent: "ask", question: "price", best: "cheapest" })).data("options")!.dishes;
    expect(shown.length).toBeGreaterThan(1);
    expect((await c.send("ok ek de do", { quantity: 1 })).data("preview")!.cart.items).toMatchObject([{ dish_id: shown[0].id, quantity: 1 }]);
    expect(await c.orders()).toEqual([]);
  });
  it("an order that names a place says where it goes, and is still an order", async () => {
    const c = await chat(any);
    const reply = await c.send("order 2 mysore masala dosas for the office", { dish: "mysore masala dosa", quantity: 2, question: "address" });
    expect(reply.text).toMatch(/address in your profile/);
    expect(reply.data("preview")!.cart.items).toMatchObject([{ quantity: 2 }]);
  });
  it("a wish with a quote that is not in the message is read a second time", async () => {
    const c = await chat(mumbai);
    const text = "chole bhature please";
    const read = (statements: Reads["statements"]) => JSON.stringify(readingOf({ dish: "chole bhature", statements }, text));
    const reply = await c.send(text, { raw: [read([{ quote: "I am allergic to dairy", value: "dairy", allergens: ["dairy"] }]), read([])] });
    expect(reply.modelCalls).toBe(2);
    expect(reply.data("wishes")!.avoid).toEqual([]);
  });
});

describe("ask or act", () => {
  const acts: [string, Reads, (d: (typeof rawDishes)[number]) => boolean][] = [
    ["Something spicy under ₹300, within 40 minutes", { wish: "spice=spicy total=300 minutes=40" }, (d) => d.spice_level >= 3 && d.price <= 300],
    ["something under 300", { wish: "total=300" }, (d) => d.price <= 300],
    ["something mild", { wish: "spice=mild" }, (d) => d.spice_level <= 2],
    ["anything in 40 minutes", { intent: "confirm", wish: "minutes=40" }, () => true],
    ["south indian please", { cuisine: "South Indian" }, () => true],
    ["something from Sweet Corner 85", { restaurant: "Sweet Corner 85" }, (d) => d.restaurant_id === "R085"],
    ["something vegetarian", { wish: "+veg" }, (d) => d.veg_type === "veg"],
  ];
  it.each(acts)("%j is enough to go on: one dish, a bill, and no order", async (text, reads, fits) => {
    const c = await chat(any);
    const reply = await c.send(text, reads);
    expect(reply.data("options")).toBeUndefined();
    expect(reply.data("question")).toBeUndefined();
    const { items } = reply.data("preview")!.cart;
    expect(items).toHaveLength(1);
    expect(fits(raw(items[0].dish_id)), items[0].name).toBe(true);
    expect(reply.text).toMatch(/my pick.*something else/);
    expect(await c.orders()).toEqual([]);
    await c.send("yes", { intent: "confirm" });
    expect(await c.orders()).toHaveLength(1);
  });
  it.each(acts)("a question with the wish of %j shows dishes and leaves the cart alone", async (text, reads) => {
    const c = await chat(any);
    const reply = await c.send(`what do you have: ${text}?`, { ...reads, intent: "ask", question: "availability" });
    expect(reply.data("options")!.dishes.length).toBeGreaterThan(0);
    expect(reply.data("preview")).toBeUndefined();
    expect((await c.cart()).items).toEqual([]);
  });
  it.each<Reads["question"]>(["spice", "price", "minutes", "other"])("'what do you have that is spicy?' read as a question about %s shows spicy dishes", async (question) => {
    const c = await chat(mumbai);
    const { dishes } = (await c.send("what do you have that is spicy?", { intent: "ask", question, wish: "spice=spicy" }, ["Sprouts Chaat is nice."])).data("options")!;
    for (const d of dishes) expect(d.spice_level, d.name).toBeGreaterThanOrEqual(3);
    expect((await c.cart()).items).toEqual([]);
  });
  it("'something for dinner' gets one question, and then a limit alone is an answer", async () => {
    const c = await chat(any);
    expect((await c.send("something for dinner", {})).data("question")).toBeDefined();
    expect((await c.cart()).items).toEqual([]);
    const reply = await c.send("under 300", { intent: "other", wish: "total=300" });
    expect(reply.data("question")).toBeUndefined();
    expect(reply.data("preview")!.cart.total).toBeLessThanOrEqual(300);
  });
  it("a limit or an allergy that is only stated fills no cart", async () => {
    const c = await chat(any);
    await c.send("my limit is 300", { intent: "other", wish: "total=300" });
    await c.send("I'm allergic to nuts", { intent: "other", wish: "+peanut" });
    expect((await c.cart()).items).toEqual([]);
  });
  it("Genie's pick does not push out a dish from another restaurant", async () => {
    const c = await chat(any);
    await c.fill(DOSA);
    const reply = await c.send("a biryani", { cuisine: "Biryani" });
    expect(reply.data("options")!.dishes.length).toBeGreaterThan(0);
    expect((await c.cart()).items.map((i) => i.dish_id)).toEqual([DOSA]);
  });
  it("'something else' after a pick shows others of the same kind, and again others after that", async () => {
    const c = await chat(any);
    const other: Reads = { intent: "edit_cart", items: [{ change: "swap", dish: null, quantity: null, replaces: null }] };
    const [picked] = (await c.send("south indian please", { cuisine: "South Indian" })).data("preview")!.cart.items;
    const first = (await c.send("something else", other)).data("options")!.dishes;
    expect(first.map((d) => d.name)).not.toContain(picked.name);
    for (const d of first) expect((rawRestaurants.find((r) => r.id === d.restaurant_id) as unknown as { cuisine: string | string[] }).cuisine).toContain("South Indian");
    const second = await c.send("something else", other);
    for (const d of second.data("options")?.dishes ?? []) expect(first.map((x) => x.name)).not.toContain(d.name);
    expect((await c.cart()).items).toMatchObject([{ dish_id: picked.dish_id }]);
  });
  it.each<[string, Reads["intent"]]>([["show me others", "ask"], ["no, something else", "decline"]])("%j read as %s still shows others", async (text, intent) => {
    const c = await chat(any);
    const [picked] = (await c.send("south indian please", { cuisine: "South Indian" })).data("preview")!.cart.items;
    const reply = await c.send(text, { intent, items: [{ change: "swap", dish: null, quantity: null, replaces: null }] });
    expect(reply.data("options")!.dishes.map((d) => d.name)).not.toContain(picked.name);
    const chosen = reply.data("options")!.dishes[0];
    expect((await c.send("the first one", { pick: 1 })).data("preview")!.cart.items).toMatchObject([{ dish_id: chosen.id }]);
  });
});

describe("a count under cards", () => {
  const three: [string, Reads][] = [["make it three", { intent: "edit_cart", quantity: 3 }], ["three please", { quantity: 3 }]];
  it.each(three)("%j asks which one, shows the cards again, and keeps the count", async (text, reads) => {
    const c = await chat(mumbai);
    const shown = (await c.send("which biryanis do you have?", { intent: "ask", question: "availability", cuisine: "Biryani" })).data("options")!.dishes;
    expect(shown.length).toBeGreaterThan(1);
    const reply = await c.send(text, reads);
    expect(reply.text).toMatch(/3.*which/i);
    expect(reply.text).not.toMatch(/empty/);
    expect(reply.data("options")!.dishes.map((d) => d.id)).toEqual(shown.map((d) => d.id));
    expect((await c.cart()).items).toEqual([]);
    expect((await c.send("the second one", { pick: 2, quantity: 1 })).data("preview")!.cart.items).toMatchObject([{ dish_id: shown[1].id, quantity: 3 }]);
  });
  it("'2 kar do' read as the second card and as a count is a count", async () => {
    const c = await chat(mumbai);
    const shown = (await c.send("which biryanis do you have?", { intent: "ask", question: "availability", cuisine: "Biryani" })).data("options")!.dishes;
    const reply = await c.send("2 kar do", { language: "hinglish", dish: shown[1].name, quantity: 2, pick: 2 });
    expect(reply.data("options")).toMatchObject({ quantity: 2 });
    expect((await c.cart()).items).toEqual([]);
    expect((await c.send(`${shown[1].name}, make it 2`, { dish: shown[1].name, quantity: 2, pick: 2 })).data("preview")!.cart.items).toMatchObject([{ dish_id: shown[1].id, quantity: 2 }]);
  });
  it.each(three)("%j under a single card takes that dish", async (text, reads) => {
    const c = await chat(mumbai);
    const [only] = (await c.send("do you have prawn curry?", { intent: "ask", question: "availability", dish: "prawn curry" })).data("options")!.dishes;
    expect((await c.send(text, reads)).data("preview")!.cart.items).toMatchObject([{ dish_id: only.id, quantity: 3 }]);
  });
  it("without cards it still asks for a dish", async () => {
    const c = await chat(mumbai);
    expect((await c.send("make it three", { intent: "edit_cart", quantity: 3 })).data("question")!.text).toMatch(/which dish/);
  });
});
