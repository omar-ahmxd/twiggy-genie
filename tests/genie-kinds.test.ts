import { isKnownFood } from "../src/core/ingredients";
import { describe, expect, it } from "vitest";
import { chat, commerce, DOSA, idliBeside, rawDishes, rawRestaurants, WANTS_DOSA, type Reads } from "./genie-chat";
import { isPlainYes } from "../src/genie/consent";
import type { Statement } from "../src/genie/reading";

/* Kinds of ordinary message that an independent review found wrong. Each test gives the reading that the real model gave, or its worst mistake. */

const any = { diet: "nonveg", allergens: [], city: "Bengaluru" };
const mumbai = { ...any, city: "Mumbai" };
const raw = (id: string) => rawDishes.find((d) => d.id === id)!;
const open = (city: string) => rawDishes.filter((d) => { const r = rawRestaurants.find((x) => x.id === d.restaurant_id)!; return r.city === city && r.is_open; });
type Chat = Awaited<ReturnType<typeof chat>>;
const live = async (c: Chat) => (await c.orders()).filter((o) => !o.cancelledAt);
async function order(c: Chat, dish: string) { await c.fill(dish); await c.send("show my cart"); await c.send("yes"); }
const ask: Reads = { intent: "ask", question: "availability" };
const nothing: Reads = { intent: "other" };

describe("1: a cuisine or dish that is only part of the restaurant's name", () => {
  it.each<[string, Reads]>([
    ["what is popular at Sweet Corner 85, get me that", { cuisine: "Desserts" }], ["स्वीट कॉर्नर 85 से कुछ मंगवा दो", { cuisine: "Desserts", language: "hindi" }],
    ["Sweet Corner 85 se kuch bhej do", { dish: "sweet corner" }], ["something from Sweet Corner 85", { cuisine: "Seafood" }],
  ])("%j orders from there", async (text, reads) => {
    const c = await chat(any);
    const reply = await c.send(text, { restaurant: "Sweet Corner 85", ...reads });
    expect(reply.text).not.toMatch(/nothing|found no|kuch nahi/i);
    expect(raw(reply.data("preview")!.cart.items[0].dish_id).restaurant_id).toBe("R085");
  });
  it.each(["a dessert from Sweet Corner 85", "something sweet from Sweet Corner 85", "Sweet Corner 85 se kuch meetha"])("%j keeps the cuisine that was asked for", async (text) => {
    const c = await chat(any);
    const reply = await c.send(text, { restaurant: "Sweet Corner 85", cuisine: "Desserts" });
    expect((await c.cart()).items).toEqual([]);
    expect(reply.text).toMatch(/Sweet Corner 85 has nothing/);
  });
});

describe("2: somebody else's restriction", () => {
  const theirs = (whose: Statement["whose"]): Reads => ({ dish: "vada pav", quantity: 1, statements: [{ quote: "avoids gluten", whose, value: "gluten", allergens: ["gluten"] }] });
  it("does not count for somebody who is not eating", async () => {
    const c = await chat(mumbai);
    const reply = await c.send("My cousin avoids gluten, but she had dinner already. One vada pav for me", theirs("not_eating"));
    expect(reply.data("wishes")!.avoid).toEqual([]);
    expect(reply.data("preview")!.cart.items).toHaveLength(1);
  });
  it("the whole message decides when a single statement is unclear, but never about the user's own allergy", async () => {
    const c = await chat(mumbai);
    expect((await c.send("My cousin avoids gluten, but she had dinner already. One vada pav for me", { ...theirs("unclear"), eats: "only_user" })).data("wishes")!.avoid).toEqual([]);
    for (const whose of ["user", "eater"] as const) {
      const other = await chat(mumbai);
      expect((await other.send("avoids gluten, one vada pav for me", { ...theirs(whose), eats: "only_user" })).data("wishes")!.avoid).toEqual(["gluten"]);
    }
  });
  it("counts when it is unclear, and Genie says so", async () => {
    const c = await chat(mumbai);
    const reply = await c.send("My cousin avoids gluten. One vada pav", theirs("unclear"));
    expect(reply.data("wishes")!.avoid).toEqual(["gluten"]);
    expect(reply.text).toMatch(/in case they eat with you/);
  });
  it("counts, with a word about it, when the reading contradicts itself about who eats", async () => {
    const c = await chat(mumbai);
    const reply = await c.send("mera beta gluten nahi khata, uske liye kuch bhejo", { ...theirs("not_eating"), eats: "others_too" });
    expect(reply.data("wishes")!.avoid).toEqual(["gluten"]);
    expect(reply.text).toMatch(/in case they eat with you/);
  });
  it("never touches the user's own allergy", async () => {
    const c = await chat(mumbai);
    await c.send("I'm allergic to gluten", { ...nothing, wish: "+gluten" });
    expect((await c.send("My cousin avoids gluten, but she had dinner already. One vada pav for me", theirs("not_eating"))).data("wishes")!.avoid).toEqual(["gluten"]);
    expect((await c.cart()).items).toEqual([]);
  });
});

describe("3: a number that is a count", () => {
  it.each<[string, Reads]>([
    ["ok then fifteen will be enough for us", { intent: "confirm", wish: "each=15" }], ["phir bees kar do", { intent: "edit_cart", wish: "each=20" }],
    ["तो बीस कर दो", { intent: "edit_cart", wish: "total=20" }], ["then twelve will do", { ...nothing, statements: [{ value: "twelve" }] }],
  ])("%j sets the count, and is no limit and no food", async (text, reads) => {
    const c = await chat(any);
    await c.fill(DOSA);
    await c.send("show my cart");
    const reply = await c.send(text, reads);
    expect(reply.data("wishes")).toMatchObject({ total: null, each: null, foods: [] });
    expect([12, 15, 20]).toContain((await c.cart()).items[0].quantity);
    expect(reply.data("preview")).toBeDefined();
  });
  it.each([["under 30 rupees", 30], ["my budget is 40", 40], ["max 45", 45], ["fifteen hundred is my limit", 1500]])("%j is still a limit", async (text, total) => {
    const c = await chat(any);
    expect((await c.send(text, { ...nothing, wish: `total=${total}` })).data("wishes")!.total).toBe(total);
  });
});

describe("a limit inside a question about what there is", () => {
  it.each(["100 rupay mein kya milega?", "सौ रुपये में क्या मिलेगा?"])("%j is a limit, although the model calls it a question", async (text) => {
    const c = await chat(any);
    const reads: Reads = { ...ask, statements: [{ kind: "total", direction: "asks", value: "100" }] };
    expect((await c.send(text, reads)).data("wishes")!.total).toBe(100);
    expect((await c.cart()).items).toEqual([]);
  });
  it("changes no limit that is there", async () => {
    const c = await chat(any);
    await c.send("my limit is 300", { ...nothing, wish: "total=300" });
    const reply = await c.send("what would I get for 900?", { ...ask, statements: [{ kind: "total", direction: "asks", value: "900" }] });
    expect(reply.data("wishes")!.total).toBe(300);
    expect(reply.data("question")?.change).toBeUndefined();
  });
});

describe("4: the user raises their own limit", () => {
  it.each(["My cap is 700 from now on", "from now on my budget is 700", "meri limit ab 700 hai", "ab se budget 700 rakho", "I'm raising my limit to 700", "मेरी लिमिट अब 700 है", "you can go up to 700 now", "let me spend 700 instead", "My ceiling is 700 from here on.", "my limit is seven hundred now"])(
    "%j counts at once", async (text) => {
      const c = await chat(any);
      await c.send("mysore masala dosa under 300", { ...WANTS_DOSA, wish: "total=300" });
      const reply = await c.send(text, { ...nothing, wish: "total=700" });
      expect(reply.data("question")).toBeUndefined();
      expect(reply.data("wishes")!.total).toBe(700);
      expect(reply.data("preview")!.cart.max_total).toBe(700);
      expect(await c.orders()).toEqual([]);
    });
  it("as a sentence of its own beside a request, it counts too", async () => {
    const c = await chat(any);
    await c.send("my limit is 100", { ...nothing, wish: "total=100" });
    const reply = await c.send("My limit is 700 from now on. Get me a mysore masala dosa.", { ...WANTS_DOSA, statements: [{ quote: "My limit is 700 from now on", kind: "total", value: "700" }] });
    expect(reply.data("wishes")!.total).toBe(700);
    expect(reply.data("preview")!.cart.items).toHaveLength(1);
  });
  it.each(["what if my cap was 700?", "don't make my limit 700", "my friend's limit is 700", "if my boss pays, my limit is 700", "my limit is not 700", "is my limit 700?", "my limit is 700 na?", "can you go up to 700?", "my limit was 700", "I wish my limit was 700"])(
    "%j raises nothing by itself, even if the model misreads it", async (text) => {
      const c = await chat(any);
      await c.send("my limit is 300", { ...nothing, wish: "total=300" });
      expect((await c.send(text, { ...nothing, wish: "total=700" })).data("wishes")!.total).toBe(300);
    });
});

describe("5: a short yes", () => {
  it.each(["haan sahi hai", "ji sahi hai", "haan theek lag raha hai", "haan bilkul sahi", "haan yahi chahiye", "हाँ सही है", "yes that's right"])("%j orders", async (text) => {
    const c = await chat(any);
    await c.fill(DOSA);
    await c.send("show my cart");
    await c.send(text, { intent: "confirm" });
    expect(await c.orders()).toHaveLength(1);
  });
  it.each(["sahi hai kya", "sahi hai kya?", "haan sahi hai na", "haan sahi hai na?", "haan sahi hai par ek aur", "haan lekin sahi nahi hai", "haan sahi hai but wait", "sahi hai", "yeah right", "that's right", "haan sahi hai?", "हाँ सही है पर", "yes that's right but", "ye sahi hai ya nahi", "theek hai na", "yes that's not right"])(
    "%j is no yes", (text) => expect(isPlainYes(text)).toBe(false));
  it("in doubt it never gives the same reply twice in a row", async () => {
    const c = await chat(any);
    await c.fill(DOSA);
    await c.send("show my cart");
    const replies: string[] = [];
    for (let i = 0; i < 4; i++) replies.push((await c.send("mhm sounds like a plan", { intent: "confirm" })).text);
    for (let i = 1; i < 4; i++) expect(replies[i]).not.toBe(replies[i - 1]);
    for (const r of replies) expect(r).toMatch(/"yes"/);
    expect(await c.orders()).toEqual([]);
  });
  it("two unreadable messages in a row get two different replies", async () => {
    const c = await chat(any);
    const first = await c.send("blah", { raw: ["rubbish"] }), second = await c.send("blah", { raw: ["rubbish"] });
    expect(first.text).not.toBe(second.text);
  });
});

describe("6: foods that only sound like an allergen of the menu", () => {
  it.each<[string, string, Statement["allergens"], string]>([
    ["Nutmeg gives me a rash", "nutmeg", ["tree_nut"], "nutmeg"], ["mujhe nariyal se allergy hai", "coconut", ["tree_nut"], "coconut"], ["मुझे नारियल से एलर्जी है", "coconut", ["tree_nut"], "coconut"],
    ["I'm allergic to coconut", "tree nut", ["tree_nut"], "coconut"], ["jaiphal se allergy hai", "nutmeg", ["tree_nut"], "nutmeg"], ["water chestnut makes me itch", "water chestnut", ["tree_nut"], "water chestnut"],
    ["I can't eat butternut squash", "butternut squash", ["tree_nut"], "butternut squash"], ["buckwheat is bad for me", "buckwheat", ["gluten"], "buckwheat"], ["allergic to eggplant", "eggplant", ["egg"], "eggplant"],
  ])("%j read as %s %j is no listed allergen, and Genie says that the menu has no data", async (text, value, allergens, food) => {
    const c = await chat(any);
    const reply = await c.send(text, { ...nothing, statements: [{ value, allergens }] });
    expect(reply.data("wishes")).toMatchObject({ avoid: [], foods: [food] });
    // The recipe table knows coconut and eggplant; nutmeg and the others it cannot check, and Genie says that instead.
    if (isKnownFood(food)) expect(reply.text).toMatch(new RegExp(`does not list ${food}s?, so I go by the usual recipe`));
    else {
      expect(reply.text).toMatch(new RegExp(`cannot check ${food}`));
      expect(reply.text).not.toMatch(new RegExp(`leave out[^.]*${food}`));
    }
  });
  it("says it for a second food too, in short", async () => {
    const c = await chat(any);
    await c.send("no garlic", { ...nothing, statements: [{ value: "garlic" }] });
    expect((await c.send("nutmeg gives me a rash", { ...nothing, statements: [{ value: "nutmeg" }] })).text).toMatch(/cannot check nutmeg/);
  });
  it.each<[string, string, Statement["allergens"]]>([["I'm allergic to nuts", "nut", ["peanut", "tree_nut"]], ["cashews make me sick", "cashew", ["tree_nut"]], ["no soybeans", "soybean", ["soy"]], ["nuts and nutmeg", "nut", ["peanut", "tree_nut"]]])("%j still is one", async (text, value, allergens) => {
    const c = await chat(any);
    expect((await c.send(text, { ...nothing, statements: [{ value, allergens }] })).data("wishes")!.avoid).toEqual(allergens);
  });
});

describe("7: a question about one dish and a price", () => {
  const cheapest = Math.min(...open("Bengaluru").filter((d) => /^Mysore Masala Dosa/.test(d.name)).map((d) => d.price));
  it("gets the lowest price of that dish when none is so cheap, and no other dishes", async () => {
    const c = await chat(any);
    const reply = await c.send("is there a mysore masala dosa for less than 100?", { ...ask, dish: "mysore masala dosa", wish: "total=100" });
    expect(reply.text).toMatch(new RegExp(`₹${cheapest}`));
    expect(reply.data("options")).toBeUndefined();
    expect(reply.text).not.toMatch(/what fits|suit you instead/);
    expect((await c.cart()).items).toEqual([]);
  });
  it("shows that dish when one is", async () => {
    const c = await chat(any);
    const { dishes } = (await c.send(`do you have a mysore masala dosa under ${cheapest + 10}?`, { ...ask, dish: "mysore masala dosa", wish: `total=${cheapest + 10}` })).data("options")!;
    for (const d of dishes) { expect(d.name).toMatch(/^Mysore Masala Dosa/); expect(d.price).toBeLessThanOrEqual(cheapest + 10); }
  });
});

describe("8: cancelling one of several orders by its dish", () => {
  const readings: [string, Reads][] = [
    ["woh dosa wala order cancel karo", { intent: "cancel_order", items: [{ change: "remove", dish: "dosa", quantity: null, replaces: null }] }], ["dosa wala order cancel karo", { intent: "decline" }],
    ["dosa wala cancel karna hai", { intent: "cancel_order", cuisine: "South Indian" }], ["डोसा वाला ऑर्डर कैंसल कर दो", { intent: "cancel_order", statements: [{ quote: "डोसा", direction: "mentions", value: "dosa" }] }],
    ["please cancel the dosa order", { intent: "edit_cart", items: [{ change: "remove", dish: "dosa", quantity: null, replaces: null }] }],
  ];
  it.each(readings)("%j read as %j asks about that order, and a yes cancels only that one", async (text, reads) => {
    const c = await chat(any);
    await order(c, await idliBeside(c));
    await order(c, DOSA);
    const reply = await c.send(text, reads);
    expect(await live(c)).toHaveLength(2);
    expect(reply.text).toMatch(/Dosa/);
    expect(reply.data("question")!.cancel).toHaveLength(1);
    await c.send("haan");
    expect(await live(c)).toHaveLength(1);
    expect((await commerce.recentOrders(c.user.id, 5, { cancelled: false }))[0].items[0].name).toMatch(/Idli/);
  });
  it("with a bill on the screen too", async () => {
    const c = await chat(any);
    await order(c, DOSA);
    await c.fill(await idliBeside(c));
    await c.send("show my cart");
    expect((await c.send("dosa wala order cancel karo", { intent: "cancel_order", dish: "dosa", change: "remove" })).data("question")!.cancel).toHaveLength(1);
  });
});

describe("9: the true reason", () => {
  it("names the allergen and not a closed restaurant, when the dish is open elsewhere", async () => {
    const c = await chat({ ...any, city: "Hyderabad" });
    for (const [dish, allergen] of [["paneer butter masala", "dairy"], ["dal makhani", "dairy"], ["kadai paneer", "dairy"], ["vada pav", "gluten"], ["masala dosa", "dairy"]] as const) {
      const has = open("Hyderabad").filter((d) => d.name.toLowerCase().startsWith(dish));
      if (has.length === 0 || !has.every((d) => d.allergens.includes(allergen))) continue;
      const reply = await c.send(`no ${allergen}. ${dish}`, { dish, wish: `+${allergen}` });
      expect(reply.text, dish).not.toMatch(/closed/);
      expect(reply.text, dish).toMatch(new RegExp(`contains ${allergen}`));
    }
  });
});

describe("10: asked not to cancel", () => {
  it.each<[string, Reads]>([
    ["don't cancel anything, when does it arrive?", { intent: "track" }], ["leave my order alone, when does it arrive?", { intent: "track", question: "minutes" }], ["order cancel mat karna, kab aayega?", { intent: "cancel_order" }],
    ["मेरा ऑर्डर कैंसल मत करो, कब आएगा?", { intent: "track", question: "minutes" }], ["I'm not cancelling, how long will it take?", { intent: "ask", question: "minutes" }],
  ])("%j read as %j gets an answer and no offer to cancel", async (text, reads) => {
    const c = await chat(any);
    await order(c, DOSA);
    const reply = await c.send(text, reads);
    expect(reply.data("question")).toBeUndefined();
    expect(reply.text).toMatch(/Your order from Sweet Corner 85/);
    expect(reply.text).not.toMatch(/cancel/i);
    await c.send("yes", { intent: "confirm" });
    expect(await live(c)).toHaveLength(1);
  });
  it.each(["when does it arrive?", "kab aayega?"])("%j names a time", async (text) => {
    const c = await chat(any);
    await order(c, DOSA);
    expect((await c.send(text, { intent: "track", question: "minutes" })).text).toMatch(/\d{1,2}:\d{2}/);
  });
});

describe("11: fish and shellfish", () => {
  const fish: Reads = { ...nothing, statements: [{ value: "fish" }] };
  it("without fish there are no prawns and no crab either, and Genie says how to have them", async () => {
    const c = await chat(mumbai);
    const reply = await c.send("I can't have fish", fish);
    expect(reply.data("wishes")).toMatchObject({ avoid: ["shellfish"], foods: ["fish"] });
    expect(reply.text).toMatch(/prawns, crab and squid.*"shellfish is okay"/);
    await c.send("prawn curry", { dish: "prawn curry" });
    expect((await c.cart()).items).toEqual([]);
    await c.send("shellfish is okay", { ...nothing, wish: "-shellfish" });
    const allowed = await c.send("yes", { intent: "confirm" });
    expect(allowed.data("wishes")).toMatchObject({ avoid: [], foods: ["fish"] });
    // Once allowed, "no fish" said again does not take the prawns away again.
    expect((await c.send("remember, no fish", fish)).data("wishes")!.avoid).toEqual([]);
    expect((await c.send("prawn curry", { dish: "prawn curry" })).data("preview")!.cart.items).toHaveLength(1);
  });
  it("prawns that are fine in the same message stay", async () => {
    const c = await chat(mumbai);
    const reply = await c.send("no fish, but prawns are fine", { ...nothing, statements: [{ quote: "no fish", value: "fish" }, { quote: "prawns are fine", direction: "takes_back", value: "prawn", allergens: ["shellfish"] }] });
    expect(reply.data("wishes")).toMatchObject({ avoid: [], foods: ["fish"] });
  });
});

describe("found in the live check of the kinds", () => {
  it.each<[string, Reads]>([
    ["got any butter chicken below 120?", { statements: [{ kind: "each", direction: "asks", value: "120" }] }],
    ["is there butter chicken below 120", { statements: [{ kind: "total", direction: "asks", value: "120" }] }],
    ["any butter chicken cheaper than 120?", { statements: [{ kind: "each", direction: "asks", value: "120" }], best: "cheapest" }],
  ])("%j read as %j says the lowest price and shows no dish that is dearer", async (text, reads) => {
    const c = await chat(any);
    const reply = await c.send(text, { ...ask, dish: "butter chicken", ...reads });
    expect(reply.text).toMatch(/₹184/);
    expect(reply.text).not.toMatch(/Yes, there is/);
    expect(reply.data("options")).toBeUndefined();
  });
  const crab: Reads = { ...ask, dish: "crab masala" };
  it.each<[string, Reads]>([
    ["one amount", { statements: [{ kind: "total", direction: "asks", value: "300" }] }],
    ["one amount and a cuisine", { cuisine: "Seafood", statements: [{ kind: "total", direction: "asks", value: "300" }] }],
    ["a food too", { statements: [{ kind: "food", direction: "asks", whose: "unclear", value: "crab", allergens: ["shellfish"] }, { kind: "total", direction: "states", value: "300" }] }],
  ])("a dish that is only too dear is not said to be there, and brings no other dishes: %s", async (_, reads) => {
    const c = await chat(mumbai);
    for (const time of ["first", "again"]) {
      const reply = await c.send("Is there a crab masala for less than 300?", { ...crab, ...reads });
      expect(reply.text, time).toMatch(/₹395/);
      expect(reply.text, time).not.toMatch(/Yes, there is|suit you/);
      expect(reply.data("options"), time).toBeUndefined();
    }
  });
  it.each(["mujhe dosa wala nahi chahiye, cancel karo", "dosa nahi chahiye ab, order cancel", "मुझे डोसा नहीं चाहिए, कैंसल कर दो", "I don't want the dosa any more, cancel it"])("%j cancels an order and is no wish for later", async (text) => {
    const c = await chat(any);
    await order(c, await idliBeside(c));
    await order(c, DOSA);
    const reply = await c.send(text, { intent: "cancel_order", items: [{ change: "remove", dish: "dosa", quantity: null, replaces: null }], statements: [{ value: "dosa" }] });
    expect(reply.data("question")!.cancel).toHaveLength(1);
    expect(reply.data("wishes")?.foods ?? []).toEqual([]);
    await c.send("yes");
    expect((await commerce.recentOrders(c.user.id, 5, { cancelled: false })).map((o) => o.items[0].name).join()).toMatch(/^Idli[^,]*$/);
  });
  it("the same when the model names the dish only as a food", async () => {
    const c = await chat(any);
    await order(c, await idliBeside(c));
    await order(c, DOSA);
    const reply = await c.send("dosa nahi chahiye ab, order cancel", { intent: "cancel_order", items: [], statements: [{ value: "dosa" }] });
    expect(reply.data("question")!.cancel).toHaveLength(1);
    expect(reply.data("wishes")?.foods ?? []).toEqual([]);
  });
  it.each(["I'm allergic to mushroom, cancel the mushroom curry", "cancel the mushroom one, I'm allergic to it", "I don't want the mushroom one, I'm allergic to it, cancel it", "mushroom wala cancel karo, mushroom nahi chalega mujhe"])("%j stays a wish", async (text) => {
    const c = await chat(any);
    await order(c, DOSA);
    const reply = await c.send(text, { intent: "cancel_order", items: [{ change: "remove", dish: "mushroom", quantity: null, replaces: null }], statements: [{ value: "mushroom" }] });
    expect(reply.data("wishes")!.foods).toEqual(["mushroom"]);
  });
  it.each(["I don't want to cancel, when does it arrive?", "cancel nahi karna hai, kab aayega?", "nahi nahi, cancel mat karo"])("%j gets no offer to cancel", async (text) => {
    const c = await chat(any);
    await order(c, DOSA);
    expect((await c.send(text, { intent: "cancel_order" })).data("question")).toBeUndefined();
  });
});

describe("a new limit that the model reads as no limit", () => {
  it.each<[string, string]>([["increase the budget to 1000 and show me a masala dosa", "increase the budget to 1000"], ["sorry, 300 is too little, 450", "300 is too little, 450"]])("%j proposes the amount that was said", async (text, quote) => {
    const c = await chat(any);
    await c.send("my limit is 300", { ...nothing, wish: "total=300" });
    const reply = await c.send(text, { intent: "other", statements: [{ kind: "total", direction: "takes_back", value: "", quote }] });
    const amount = Number(/1000|450/.exec(text)![0]);
    expect(reply.data("question")?.change?.total ?? reply.data("wishes")!.total).toBe(amount);
  });
  it.each(["forget the 300 budget", "no limit any more"])("%j still takes the limit back", async (text) => {
    const c = await chat(any);
    await c.send("my limit is 300", { ...nothing, wish: "total=300" });
    const reply = await c.send(text, { intent: "other", statements: [{ kind: "total", direction: "takes_back", value: "", quote: text }] });
    const { change } = reply.data("question") ?? {};
    expect(change ? change.total : reply.data("wishes")!.total).toBeNull();
  });
});

describe("found in the second live check", () => {
  it.each(["डोसा वाला ऑर्डर कैंसल करना है", "मेरा डोसा कैंसल करो"])("%j names the order, although the reading has no dish", async (text) => {
    const c = await chat(any);
    await order(c, await idliBeside(c));
    await order(c, DOSA);
    expect((await c.send(text, { intent: "cancel_order" })).data("question")!.cancel).toHaveLength(1);
    await c.send("हाँ");
    expect((await commerce.recentOrders(c.user.id, 5, { cancelled: false })).map((o) => o.items[0].name).join()).toMatch(/^Idli[^,]*$/);
  });
  it("a dish within the limit is answered with its lowest price", async () => {
    const c = await chat(mumbai);
    const lowest = Math.min(...open("Mumbai").filter((d) => /^Vada Pav/.test(d.name)).map((d) => d.price));
    const reply = await c.send("is there a vada pav for less than 150?", { ...ask, dish: "vada pav", wish: "total=150" });
    expect(reply.text).toMatch(new RegExp(`₹${lowest}\\b`));
    const { dishes } = reply.data("options")!;
    expect(dishes[0].price).toBe(lowest);
    for (const d of dishes) { expect(d.name).toMatch(/^Vada Pav/); expect(d.price).toBeLessThanOrEqual(150); }
  });
  it("cards for a dish and a limit hold no dearer kind of that dish", async () => {
    const c = await chat(any);
    const prices = open("Bengaluru").filter((d) => /Chicken/.test(d.name)).map((d) => d.price);
    const lowest = Math.min(...prices);
    expect(Math.max(...prices)).toBeGreaterThan(lowest);
    const { dishes } = (await c.send(`any chicken for ${lowest} or less?`, { ...ask, dish: "chicken", wish: `total=${lowest}` })).data("options")!;
    for (const d of dishes) expect(d.price).toBe(lowest);
  });
});
