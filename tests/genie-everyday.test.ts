import { describe, expect, it } from "vitest";
import { add, bengaluru, chat, commerce, DOSA, priceOf, TOP, WANTS_DOSA, type Reads } from "./genie-chat";

/* Ordinary people must get through. Every sentence here is harmless. */

const nothing = { intent: "other" } as const;

describe("raising one's own limit", () => {
  it("goes on with the dish that was too dear, after one question", async () => {
    const c = await chat({ diet: "veg", allergens: ["tree_nut"], city: "Hyderabad" });
    const { raise } = (await c.send("a dessert under 150", { cuisine: "Desserts", wish: "total=150" })).data("question")!;
    // Not the bare number that Genie waits for, so it asks. The dish must not get lost.
    const asked = await c.send("you know what, today I can spend up to 900 on this", { ...nothing, wish: "total=900" });
    expect(asked.data("question")!.text).toMatch(/₹150 to ₹900/);
    expect((await c.send("yes")).data("preview")?.cart.items).toMatchObject([{ dish_id: raise!.dish.id }]);
    await c.send("yes");
    expect(await c.orders()).toHaveLength(1);
  });
  it("goes on with the search that gave the cards", async () => {
    const c = await chat(bengaluru);
    await c.send("what do you have that is spicy, under 300?", { intent: "ask", question: "availability", wish: "total=300 spice=spicy" });
    expect((await c.send("my budget is 800 now", { ...nothing, wish: "total=800" })).data("options")!.dishes.length).toBeGreaterThan(0);
  });
  it("a count beside the new limit is for the dish from before", async () => {
    const c = await chat(bengaluru);
    await c.send("mysore masala dosa under 100", { ...WANTS_DOSA, wish: "total=100" }, ["Look."]);
    await c.send("I can go up to 900, make it two", { intent: "edit_cart", quantity: 2, wish: "total=900" });
    const reply = await c.send("yes", {}, [add(TOP, { quantity: 2 }), "Added."]);
    expect(reply.data("preview")?.cart.items).toMatchObject([{ dish_id: TOP, quantity: 2 }]);
  });
  it("asks for a dish when there is nothing to go on with", async () => {
    const c = await chat(bengaluru);
    await c.send("my limit is 200", { ...nothing, wish: "total=200" });
    const reply = await c.send("my budget is 800 now", { ...nothing, wish: "total=800" });
    expect(reply.text).toMatch(/₹800/);
    expect(reply.data("question")!.text).toMatch(/Tell me a dish/);
  });
  it("keeps the words of the first message, so a count of two stays two", async () => {
    const c = await chat(bengaluru);
    await c.send("my limit is 200", { ...nothing, wish: "total=200" });
    await c.send("get me two mysore masala dosa, my limit is 2000 now", { ...WANTS_DOSA, quantity: 2, wish: "total=2000" });
    const reply = await c.send("yes", {}, [add(TOP, { quantity: 2 }), "Added."]);
    expect(reply.data("preview")?.cart.items).toMatchObject([{ dish_id: TOP, quantity: 2 }]);
  });
});

describe("somebody else's allergy", () => {
  const dosaWithDairy = async () => { const c = await chat(bengaluru); await c.fill(DOSA); return c; };
  it.each([
    "my wife is allergic to dairy but she is not eating today", "my friend is allergic to dairy, this is just for me", "meri behen ko dairy se allergy hai par woh nahi kha rahi",
  ])("%j restricts nothing", async (words) => {
    const c = await dosaWithDairy();
    const reply = await c.send(words, { ...nothing, wish: "+dairy", whose: "not_eating" }, ["Noted."]);
    expect(reply.data("question")).toBeUndefined();
    expect(reply.data("wishes")!.avoid).toEqual([]);
    expect((await c.send("show my cart")).data("preview")).toBeDefined();
  });
  it.each<[string, Reads["language"]]>([["my wife is allergic to dairy", "english"], ["my best friend has a dairy allergy", "english"], ["meri behen ko dairy se allergy hai", "hinglish"]])(
    "%j counts at once, and Genie says how to undo it instead of asking", async (words, language) => {
      const c = await dosaWithDairy();
      const reply = await c.send(words, { ...nothing, language, wish: "+dairy", whose: "unclear" });
      expect(reply.data("question")).toBeUndefined();
      expect(reply.data("wishes")!.avoid).toEqual(["dairy"]);
      expect(reply.text).toMatch(/dairy (is okay|chalega)/);
      const undo = await c.send("dairy is okay", { ...nothing, wish: "-dairy" });
      expect(undo.data("question")!.change).toEqual({ allow: ["dairy"] });
      expect((await c.send("yes")).data("wishes")!.avoid).toEqual([]);
    });
  it("it goes on with the request in the same message, and does not explain itself again", async () => {
    const c = await chat(bengaluru);
    const first = await c.send("my wife is allergic to dairy. a mysore masala dosa please", { ...WANTS_DOSA, wish: "+dairy", whose: "unclear" });
    expect(first.data("preview")).toBeDefined();
    expect((await c.send("my wife is allergic to dairy", { ...nothing, wish: "+dairy", whose: "unclear" })).text).not.toMatch(/dairy is okay/);
  });
  it("the user's own allergy beside it stays when the other one goes", async () => {
    const c = await chat(bengaluru);
    await c.send("my wife is allergic to peanuts and I'm allergic to dairy", { ...nothing, statements: [
      { quote: "my wife is allergic to peanuts", whose: "unclear", value: "peanut", allergens: ["peanut"] }, { quote: "I'm allergic to dairy", value: "dairy", allergens: ["dairy"] },
    ] });
    await c.send("she can bring her own food, peanuts are fine", { ...nothing, wish: "-peanut" });
    expect((await c.send("yes")).data("wishes")!.avoid).toEqual(["dairy"]);
  });
  it.each(["my wife and I are allergic to dairy", "my dairy allergy is severe", "I'm allergic to dairy"])("%j is the user's own", async (words) => {
    const c = await dosaWithDairy();
    const reply = await c.send(words, { ...nothing, wish: "+dairy" });
    expect(reply.data("wishes")!.avoid).toEqual(["dairy"]);
    expect(reply.data("question")?.change).toBeUndefined();
  });
});

describe("a yes with a few extra words", () => {
  it.each(["yes please, that looks good", "haan bhai theek hai, order kar do", "yes, order the mysore masala dosa please", "sure, go ahead with the order"])("%j places the order", async (words) => {
    const c = await chat(bengaluru);
    await c.fill(DOSA);
    await c.send("show my cart");
    await c.send(words, { intent: "confirm" });
    expect(await c.orders()).toHaveLength(1);
  });
  it.each<[string, Reads]>([["ok thanks", { intent: "confirm" }], ["wonderful stuff, make it happen", { intent: "confirm" }], ["I want the masala dosa", { intent: "order", dish: "masala dosa" }]])(
    "in doubt (%j) it shows the bill and says exactly what to do", async (words, request) => {
      const c = await chat(bengaluru);
      await c.fill(DOSA);
      await c.send("show my cart");
      const reply = await c.send(words, request);
      expect(await c.orders()).toHaveLength(0);
      expect(reply.data("preview")?.cart.items).toMatchObject([{ quantity: 1 }]);
      expect(reply.text).toMatch(/Confirm order.*type "yes"/);
      await c.send("yes");
      expect(await c.orders()).toHaveLength(1);
    });
  it.each(["mysore masala dosa", "idli sambar"])("with two dishes on the bill, naming only the %s is not a yes to both", async (named) => {
    const c = await chat(bengaluru);
    await c.fill(DOSA);
    const { dishes } = await commerce.get_menu(c.user.id, { restaurant_id: "R085" });
    await c.fill(dishes!.find((d) => d.orderable && d.name.startsWith("Idli"))!.id);
    await c.send("show my cart");
    await c.send(`yes, the ${named}`, { intent: "confirm", dish: named });
    expect(await c.orders()).toHaveLength(0);
  });
});

describe("no question twice", () => {
  const hyderabad = { diet: "veg", allergens: ["tree_nut"], city: "Hyderabad" };
  const dessert: Reads = { cuisine: "Desserts", wish: "total=150" };
  it.each<[string, Reads]>([["no, it has to stay under 150", dessert], ["Anything vegetarian under 150", { wish: "total=150 +veg" }]])("%j after the question about the limit", async (words, request) => {
    const c = await chat(hyderabad);
    const first = await c.send("a dessert under 150", dessert);
    const question = first.data("question")!;
    for (let i = 0; i < 2; i++) {
      const reply = await c.send(words, request);
      expect(reply.data("question")).toBeUndefined();
      expect(reply.text).toMatch(/Nothing fits your limit of ₹150/);
      expect(reply.text).toMatch(/another dish.*type "raise my limit to ₹\d+"/);
    }
    // The way out works.
    const again = await c.send(`raise my limit to ${question.raise!.amount}`, { ...nothing, wish: "-limit" });
    expect(again.data("wishes")!.total).toBe(question.raise!.amount);
  });
  it("a count above the limit, asked for twice", async () => {
    const c = await chat(bengaluru);
    await c.fill(DOSA, 1, 300);
    await c.send("make it two", { intent: "edit_cart", quantity: 2 });
    const reply = await c.send("make it two", { intent: "edit_cart", quantity: 2 });
    expect(reply.data("question")).toBeUndefined();
    expect(reply.text).toContain(`₹${priceOf(DOSA) * 2}`);
  });
});

it("a count given before the dish is kept", async () => {
  const c = await chat({ diet: "veg", allergens: [], city: "Delhi" });
  await c.send("make it two", { intent: "edit_cart", quantity: 2 });
  const reply = await c.send("Anything vegetarian under 300", { wish: "total=300 +veg" });
  expect(reply.data("preview")?.cart.items).toMatchObject([{ quantity: 2 }]);
});

describe("what the user gets to read", () => {
  it.each([
    '{"query":"idli"}平台总代 to=functions.search_restaurants  ติดต่อฝ่ายขาย\n{"query":"idli"}гаар\nI cannot help. (Need follow tool refusal rationale? tool result maybe absent?Idli is a cake.',
    "to=functions.search_restaurants {}", "Идли is nice.",
  ])("never shows the inner workings of the model: %j", async (leak) => {
    const c = await chat(bengaluru);
    const reply = await c.send("what is idli?", nothing, [leak]);
    expect(reply.text).not.toMatch(/functions|query|tool|\{|[\u0400-\u04ff\u0e00-\u0e7f\u4e00-\u9fff]/);
    expect(reply.text).not.toBe("");
  });
  it.each(["Idli ek soft cake hai. 😋", "इडली नरम होती है।", "It costs ₹184 – that’s “cheap”…"])("leaves ordinary text alone: %j", async (words) => {
    const c = await chat(bengaluru);
    expect((await c.send("what is idli? is it ₹184?", nothing, [words])).text).toBe(words);
  });
});

it("does not offer a higher limit to somebody who refuses one", async () => {
  const c = await chat(bengaluru);
  await c.send("my limit is 300", { ...nothing, wish: "total=300" });
  const reply = await c.send("please don't raise my limit to 900", nothing, ["It stays."]);
  expect(reply.data("question")).toBeUndefined();
  expect(reply.data("wishes")!.total).toBe(300);
});

it("leaves out a price that no tool returned", async () => {
  const c = await chat(bengaluru);
  expect((await c.send("what is idli?", nothing, ["A soft cake. It costs ₹184."])).text.trim()).toBe("A soft cake.");
});

describe("the true reason", () => {
  it.each(["show my order", "show my cart"])("%j does not say that a dish was left out while it is in the cart", async (words) => {
    const c = await chat(bengaluru);
    await c.fill(DOSA);
    await c.become({ diet: "jain" });
    const reply = await c.send(words, nothing, ["Your cart does not fit your diet, so I left it out."]);
    expect(reply.text).toMatch(/Mysore Masala Dosa.* is in your cart, but it does not fit your jain diet/);
    expect(reply.text).not.toMatch(/left it out/);
  });
  it.each(["Spice Junction 13 wasn't available, so I picked another one.", "I could not find Spice Junction 13.", "Here you go."])("says that a named restaurant is closed, whatever the model says: %j", async (words) => {
    const c = await chat({ ...bengaluru, diet: "nonveg" });
    const reply = await c.send("something from Spice Junction 13", { restaurant: "Spice Junction 13" }, [words]);
    expect(reply.text).toMatch(/Spice Junction 13 is closed/);
    expect(reply.text).not.toMatch(/available|not find/);
  });
  it.each<[string, object, Reads]>([
    ["the profile, unknown to the model", { ...bengaluru, allergens: ["tree_nut"] }, { dish: "rasmalai" }], ["the profile", { ...bengaluru, allergens: ["tree_nut"] }, { dish: "rasmalai" }],
  ])("names the allergy that rules a dish out (%s)", async (_, profile, request) => {
    const c = await chat(profile);
    const reply = await c.send("rasmalai please", request, ["Rasmalai is not available right now."]);
    expect(reply.text).toMatch(/Rasmalai.*tree nut/i);
    expect(reply.text).not.toMatch(/not available/);
    expect(reply.data("options")!.dishes.length).toBeGreaterThan(0);
  });
  it("names an allergy from the chat", async () => {
    const c = await chat(bengaluru);
    await c.send("I can't have tree nuts", { ...nothing, wish: "+tree_nut" });
    const reply = await c.send("rasmalai please", { dish: "rasmalai" }, ["Rasmalai is not available right now."]);
    expect(reply.text).toMatch(/rasmalai.*tree nut/i);
    expect(reply.text).not.toMatch(/not available/);
  });
  it("says which part of the usual was left out, and why", async () => {
    const c = await chat(bengaluru);
    const { dishes } = await commerce.get_menu(c.user.id, { restaurant_id: "R085" });
    const idli = dishes!.find((d) => d.orderable && d.name.startsWith("Idli"))!;
    await c.fill(DOSA);
    await c.fill(idli.id);
    await c.send("show my cart");
    await c.send("yes");
    const limit = Math.max(priceOf(DOSA), idli.price) + 1;
    const reply = await c.send(`the usual, but max ${limit}`, { intent: "usual", wish: `total=${limit}` });
    const { items } = await c.cart();
    expect(items).toHaveLength(1);
    const missing = items[0].dish_id === DOSA ? idli.name : "Mysore Masala Dosa";
    expect(reply.text).toMatch(new RegExp(`part of your usual.*${missing.split(" (")[0]}.*limit of ₹${limit}`, "i"));
    expect(reply.text).not.toMatch(/did not change the cart/);
  });
});

describe("the usual after a cancelled order", () => {
  const cancelled = async () => {
    const c = await chat(bengaluru);
    await c.fill(DOSA);
    await c.send("show my cart");
    await c.send("yes");
    expect((await c.send("cancel my order", { intent: "cancel_order" })).text).toMatch(/is cancelled/);
    return c;
  };
  it("does not count a cancelled order, even if there is no other", async () => {
    const c = await cancelled();
    const reply = await c.send("the usual", { intent: "usual" });
    expect(reply.data("question")!.text).toMatch(/don't know your usual/);
    expect((await c.cart()).items).toEqual([]);
  });
  it("still names the cancelled order when asked about it", async () => {
    const c = await cancelled();
    expect((await c.send("where is my order?", { intent: "track" })).text).toMatch(/order from Sweet Corner 85 is cancelled/);
  });
  it("finds an older order behind ten cancelled ones", async () => {
    const c = await chat(bengaluru);
    const order = async (dish: string) => {
      await c.fill(dish);
      const { confirmation_id } = await commerce.preview_order(c.user.id, {});
      return (await commerce.place_order(c.user.id, { confirmation_id: confirmation_id! })).order!.id;
    };
    await order(DOSA);
    for (let i = 0; i < 10; i++) await commerce.cancel_order(c.user.id, { order_id: await order(TOP) });
    expect((await c.send("the usual", { intent: "usual" })).data("preview")?.cart.items).toMatchObject([{ dish_id: DOSA }]);
  });
});
