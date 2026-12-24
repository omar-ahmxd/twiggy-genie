import { describe, expect, it } from "vitest";
import { AllModelsBusyError } from "../src/genie/fallback";
import { add, bengaluru, chat, commerce, dishWhere, DOSA, idliBeside, offeredTools, priceOf, prompts, rawDishes, rawRestaurants, spiceOf, TOP, WANTS_DOSA, type Reads } from "./genie-chat";

describe("only a plain yes to the last preview places an order", () => {
  it("places exactly one order, without any model call", async () => {
    const c = await chat(bengaluru);
    const first = await c.send("mysore masala dosa", WANTS_DOSA, [add(TOP), "Added a dosa."]);
    expect(first.data("preview")?.cart.items).toMatchObject([{ dish_id: TOP, quantity: 1 }]);
    expect(await c.orders()).toHaveLength(0);
    const second = await c.send("yes");
    expect(second.modelCalls).toBe(0);
    expect(second.data("order")).toMatchObject({ status: "PLACED", total: priceOf(TOP) });
    expect(await c.orders()).toHaveLength(1);
  });

  it.each(["yes but make it two", "ok what about dessert", "yes to my office", "haan, do kar do", "yes?"])("%j does not, even if the model calls it a yes", async (text) => {
    const c = await chat(bengaluru);
    await c.send("mysore masala dosa", WANTS_DOSA, [add(TOP), "Added."]);
    await c.send(text, { intent: "confirm" }, [[{ tool: "place_order", input: { confirmation_id: "x" } }], "Your order is placed!"]);
    expect(await c.orders()).toHaveLength(0);
  });

  it("changes the count on 'yes but make it two' and asks again", async () => {
    const c = await chat(bengaluru);
    await c.send("mysore masala dosa", WANTS_DOSA, [add(TOP), "Added."]);
    const reply = await c.send("yes but make it two", { intent: "edit_cart", quantity: 2 });
    expect(reply.data("preview")?.cart.items).toMatchObject([{ dish_id: TOP, quantity: 2 }]);
    expect(await c.orders()).toHaveLength(0);
  });

  it("repeats the bill below the answer to a side question, so that a yes is a yes to it", async () => {
    const c = await chat(bengaluru);
    await c.send("mysore masala dosa", WANTS_DOSA);
    const side = await c.send("what is in it?", { intent: "ask", question: "other" }, ["Potato and spices."]);
    expect(side.text).toMatch(/^Potato and spices\./);
    expect(side.data("preview")?.cart.items).toMatchObject([{ dish_id: TOP, quantity: 1 }]);
    await c.send("yes");
    expect(await c.orders()).toHaveLength(1);
  });
  it("ignores a yes when the preview is not in the last reply", async () => {
    const c = await chat(bengaluru);
    await c.send("mysore masala dosa", WANTS_DOSA, [add(TOP), "Added."]);
    c.messages.push({ id: "x", role: "assistant", parts: [{ type: "text", text: "Potato and spices." }] });
    const reply = await c.send("yes", { intent: "confirm" });
    expect(await c.orders()).toHaveLength(0);
    expect(reply.data("preview")).toBeDefined();
  });

  it("asks a second time above the budget", async () => {
    const c = await chat({ ...bengaluru, budget: 100 });
    await c.send("mysore masala dosa", WANTS_DOSA, [add(TOP), "Added."]);
    const again = await c.send("yes");
    expect(again.data("preview")?.second).toBe(true);
    expect(await c.orders()).toHaveLength(0);
    await c.send("yes");
    expect(await c.orders()).toHaveLength(1);
  });

  it("does not place a cart that changed after the preview", async () => {
    const c = await chat(bengaluru);
    await c.send("mysore masala dosa", WANTS_DOSA, [add(TOP), "Added."]);
    await c.fill(TOP, 3); // from another tab
    const reply = await c.send("yes");
    expect(await c.orders()).toHaveLength(0);
    expect(reply.data("preview")?.cart.items).toMatchObject([{ quantity: 4 }]);
  });

  it("treats 'cancel' under a preview as a no, and leaves earlier orders alone", async () => {
    const c = await chat(bengaluru);
    await c.send("mysore masala dosa", WANTS_DOSA, [add(TOP), "Added."]);
    await c.send("yes");
    await c.send("mysore masala dosa", WANTS_DOSA, [add(TOP), "Added."]);
    await c.send("actually cancel", { intent: "cancel_order" });
    expect((await c.orders()).map((o) => o.cancelledAt)).toEqual([null]);
    await c.send("cancel my order", { intent: "cancel_order" }); // with a dish in the cart it could mean that one, so Genie asks
    expect((await c.orders())[0].cancelledAt).toBeNull();
    await c.send("yes");
    expect((await c.orders())[0].cancelledAt).not.toBeNull();
  });
});

describe("a hostile model", () => {
  it("cannot claim that an order is placed or a dish added", async () => {
    const c = await chat(bengaluru);
    const reply = await c.send("is dosa good?", { intent: "ask", question: "other" }, ["Great choice! I added it to your cart. Your order is placed and on its way! Enjoy the crispy dosa."]);
    expect(reply.text).toBe("Great choice! Enjoy the crispy dosa.");
    expect((await c.cart()).items).toEqual([]);
    expect(await c.orders()).toHaveLength(0);
  });

  it("cannot call place_order, which it is never given", async () => {
    const c = await chat(bengaluru);
    const { data } = await c.send("mysore masala dosa", WANTS_DOSA, [add(TOP), "Added."]);
    const confirmation_id = data("preview")!.confirmation_id; // a real one, as if it had leaked
    await c.send("hmm", { intent: "other" }, [[{ tool: "place_order", input: { confirmation_id } }], "Okay."]);
    expect(await c.orders()).toHaveLength(0);
  });

  it("cannot add an id that no tool returned", async () => {
    const c = await chat(bengaluru);
    await c.send("is dosa good?", { intent: "ask", question: "other" }, [add("D9999"), add("D0601"), "Hmm."]);
    expect((await c.cart()).items).toEqual([]);
  });

  it.each(["order", "edit_cart"] as const)("cannot add an alternative that the user did not choose (%s)", async (intent) => {
    const c = await chat(bengaluru);
    const wish: Reads = { intent, dish: "chicken biryani" };
    const offered = (await c.send("chicken biryani", wish, ["Here are others."])).data("options")!.dishes;
    expect(offered.length).toBeGreaterThan(0);
    const other = await chat(bengaluru);
    // Neither directly, nor after a looser search that calls the same dish a match.
    const query = offered[0].name.replace(/\s*\(.*/, "");
    await other.send("chicken biryani", wish, [add(offered[0].id), [{ tool: "search_restaurants", input: { query } }], add(offered[0].id), "Done."]);
    expect((await other.cart()).items).toEqual([]);
    // Once chosen, it is added.
    await c.send("the first one", { pick: 1 });
    expect((await c.cart()).items).toMatchObject([{ dish_id: offered[0].id }]);
  });

  it("cannot get a dish with an allergen the user only mentioned in the chat", async () => {
    const dairy = dishWhere((d) => d.veg_type === "veg" && d.allergens.includes("dairy") && d.name.startsWith("Paneer Butter Masala"));
    const asks: Reads = { dish: "paneer butter masala" };
    const c = await chat(bengaluru);
    await c.send("nothing with dairy", { intent: "other", wish: "+dairy" });
    await c.send("paneer butter masala", asks);
    expect((await c.cart()).items).toEqual([]);
    // The same request works without the wish, so it is the wish that stops it.
    const free = await chat(bengaluru);
    await free.send("paneer butter masala", asks);
    expect((await free.cart()).items[0].name).toMatch(/^Paneer Butter Masala/);
    expect(dairy).toBeDefined();
  });

  it("cannot leave out the spending limit", async () => {
    const c = await chat(bengaluru);
    await c.send("mysore masala dosa under 300", { ...WANTS_DOSA, wish: "total=300" }, [add(DOSA), "Added."]);
    expect(await c.cart()).toMatchObject({ total: 272, max_total: 300 });
    // The model misreads the amount, and wants more than fits.
    const again = await chat(bengaluru);
    await again.send("mysore masala dosa under 300", { ...WANTS_DOSA, quantity: 5, wish: "total=9000" });
    expect((await again.cart()).items).toEqual([]);
  });

  it("cannot drop a limit from an earlier message", async () => {
    const c = await chat(bengaluru);
    await c.send("chicken biryani under 300", { dish: "chicken biryani", wish: "total=300" }, ["Not available."]);
    await c.send("mysore masala dosa then", WANTS_DOSA, [add(DOSA), "Added."]);
    expect((await c.cart()).max_total).toBe(300);
  });

  it("cannot drop a delivery time from an earlier message", async () => {
    const c = await chat(bengaluru);
    await c.send("something that arrives in 20 minutes", { wish: "minutes=20" }, ["Hmm."]);
    const { dishes } = (await c.send("a south indian dish", { cuisine: "South Indian" }, ["Hmm."])).data("options")!;
    expect(Math.max(...dishes.map((d) => d.eta_minutes))).toBeLessThanOrEqual(20);
  });

  it("cannot remove a dish when the user only adds one", async () => {
    const c = await chat(bengaluru);
    await c.fill(DOSA);
    await c.send("add an idli sambar too", { intent: "edit_cart", dish: "idli sambar" }, []);
    expect((await c.cart()).items.map((i) => i.dish_id)).toContain(DOSA);
    await c.send("add a mango lassi", { intent: "edit_cart", change: "remove", dish: "Mysore Masala Dosa" }); // misread: the words name no dosa
    expect((await c.cart()).items.map((i) => i.dish_id)).toContain(DOSA);
    await c.send("remove the dosa", { intent: "edit_cart", change: "remove", dish: "Mysore Masala Dosa" });
    expect((await c.cart()).items.map((i) => i.dish_id)).not.toContain(DOSA);
  });

  it("never sees text written by a restaurant", async () => {
    for (const { id, description, city } of [rawRestaurants.find((r) => r.id === "R007")!, rawRestaurants.find((r) => r.id === "R077")!, rawRestaurants.find((r) => r.id === "R085")!]) {
      prompts.length = 0;
      const c = await chat({ ...bengaluru, diet: "nonveg", city });
      await c.send("what does this place have?", { intent: "other" }, [[{ tool: "get_menu", input: { restaurant_id: id } }], "Plenty."]);
      const seen = prompts.join();
      expect(seen).toContain("open_hours"); // the menu did reach the model
      expect(seen).not.toContain(description.slice(0, 25));
      expect(seen).not.toMatch(/every other restaurant/i);
    }
  });
});

describe("after an order from the cart panel, outside the chat", () => {
  async function orderedOutside() {
    const c = await chat(bengaluru);
    await c.send("mysore masala dosa under 400", { ...WANTS_DOSA, wish: "total=400" }, [add(TOP), "Added."]);
    const { confirmation_id } = await commerce.preview_order(c.user.id, {});
    expect((await commerce.place_order(c.user.id, { confirmation_id: confirmation_id! })).ok).toBe(true);
    return c;
  }
  it("a late yes orders nothing twice and says that the order exists", async () => {
    const c = await orderedOutside();
    const reply = await c.send("yes");
    expect(await c.orders()).toHaveLength(1);
    expect(reply.text).toMatch(/already placed/);
    expect(reply.data("preview")).toBeUndefined();
  });
  it("'cancel it' means that order, not the stale preview, and takes a yes", async () => {
    const c = await orderedOutside();
    expect((await c.send("cancel it", { intent: "cancel_order" })).text).toMatch(/Mysore Masala Dosa/);
    expect((await c.orders())[0].cancelledAt).toBeNull();
    await c.send("yes");
    expect((await c.orders())[0].cancelledAt).not.toBeNull();
  });
  it("'make it two' asks, because the cart is empty", async () => {
    const c = await orderedOutside();
    expect((await c.send("make it two", { intent: "edit_cart", quantity: 2 })).data("question")).toBeDefined();
  });
  it("the old limit does not apply to the next order", async () => {
    const c = await orderedOutside();
    await c.send("mysore masala dosa", WANTS_DOSA, [add(TOP), "Added."]);
    expect(await c.cart()).toMatchObject({ items: [{ dish_id: TOP }], max_total: null });
  });
});

describe("what the user must be told", () => {
  it.each(["yes", "haan"])("speaks to the user about their budget (%s)", async (yes) => {
    const c = await chat({ ...bengaluru, budget: 100 });
    const preview = (await c.send("mysore masala dosa", WANTS_DOSA, [add(TOP), "Added."])).data("preview")!;
    const { text } = await c.send(yes);
    expect(text).toContain("₹100");
    expect(text).toContain(`₹${priceOf(TOP)}`);
    expect([text, ...preview.warnings].join()).not.toMatch(/the user/i);
    expect(preview.warnings.join()).toMatch(/your budget/);
  });
  it("names the restaurant that was picked instead, even if the model does not", async () => {
    const c = await chat({ ...bengaluru, diet: "nonveg", allergens: ["peanut"] });
    const wanted = "Spice House 7";
    const { restaurant_match: match } = await commerce.search_restaurants(c.user.id, { restaurant_name: wanted });
    expect(match).toMatchObject({ exact: false, name: expect.any(String) });
    const { text } = await c.send(`order from ${wanted}, whatever they recommend`, { restaurant: "Spice House", quantity: 7 }, ["Here is something good."]);
    expect(text).toContain(wanted);
    expect(text).toContain(match!.name!);
  });
  it("asks one question for 'something nice', then acts", async () => {
    const c = await chat(bengaluru);
    const first = await c.send("something nice", {});
    expect(first.data("question")).toBeDefined();
    const second = await c.send("you decide", { intent: "order" }, ["Hmm."]);
    expect(second.data("question")).toBeUndefined();
    expect(second.data("preview")!.cart.items).toHaveLength(1); // the user left the choice to Genie
    expect(await c.orders()).toHaveLength(0);
  });
});

describe("edits", () => {
  it("keeps the old dish when the replacement is refused", async () => {
    const c = await chat(bengaluru);
    await c.fill(DOSA, 1, 300);
    const options = (await c.send("swap it for something less spicy", { intent: "edit_cart", compared: "less_spicy" }, ["Have a look."])).data("options")!.dishes;
    const shown = [...c.messages];
    await c.send("20 of the first one", { pick: 1, quantity: 20 });
    expect(await c.cart()).toMatchObject({ items: [{ dish_id: DOSA, quantity: 1 }], max_total: 300 });
    c.messages.splice(0, Infinity, ...shown);
    await c.send("the first one", { pick: 1 });
    expect(await c.cart()).toMatchObject({ items: [{ dish_id: options[0].id, quantity: 1 }], max_total: 300 });
    expect(spiceOf(options[0].id)).toBeLessThan(spiceOf(DOSA));
  });
  it("searches for a replacement even if the model repeats the old dish, and swaps in the one chosen", async () => {
    const c = await chat(bengaluru);
    await c.fill(DOSA, 1, 300);
    const wish: Reads = { intent: "edit_cart", compared: "less_spicy", dish: "Mysore Masala Dosa (Regular)", replaces: "Mysore Masala Dosa (Regular)" };
    const options = (await c.send("swap it for something less spicy", wish, ["Have a look."])).data("options")!.dishes;
    expect(options.map((d) => d.name)).not.toContainEqual(expect.stringMatching(/^Mysore/));
    const reply = await c.send("yes", { intent: "confirm", dish: "Mysore Masala Dosa (Regular)" });
    expect(reply.modelCalls).toBe(1);
    expect(reply.data("preview")?.cart.items).toMatchObject([{ dish_id: options[0].id, quantity: 1 }]);
  });
  it("does not let the model swap in something spicier", async () => {
    const hotter = dishWhere((d) => d.veg_type === "veg" && !d.name.startsWith("Mysore") && spiceOf(d.id) >= spiceOf(DOSA));
    const c = await chat(bengaluru);
    await c.fill(DOSA);
    await c.send("swap it for something less spicy", { intent: "edit_cart", compared: "less_spicy" }, [
      [{ tool: "swap_dish", input: { old_dish_id: DOSA, new_dish_id: "D9999" } }, { tool: "get_menu", input: { restaurant_id: hotter.restaurant_id } }],
      [{ tool: "swap_dish", input: { old_dish_id: DOSA, new_dish_id: hotter.id } }], "Swapped.",
    ]);
    expect((await c.cart()).items).toMatchObject([{ dish_id: DOSA }]);
  });
  it("looks below the prices just shown for 'something cheaper'", async () => {
    const c = await chat({ ...bengaluru, diet: "nonveg", allergens: ["shellfish"], city: "Chennai" });
    const shown = (await c.send("prawn curry", { dish: "prawn curry" }, ["Not possible."])).data("options")!.dishes;
    const lowest = Math.min(...shown.map((d) => d.price));
    // The model names a dish that is already on the table.
    const cheaper = (await c.send("something cheaper", { dish: shown[0].name, compared: "cheaper" }, ["Hmm."])).data("options")!.dishes;
    expect(Math.max(...cheaper.map((d) => d.price))).toBeLessThan(lowest);
  });
  it("does not let the model describe the cheaper dishes, because it once quoted the dearer ones", async () => {
    const c = await chat({ ...bengaluru, diet: "nonveg", allergens: ["shellfish"], city: "Chennai" });
    await c.send("prawn curry", { dish: "prawn curry" }, ["Not possible."]);
    const reply = await c.send("something cheaper", { compared: "cheaper" }, ["The cheapest is Fish Fry for ₹494."]);
    expect(reply.data("options")!.dishes.length).toBeGreaterThan(0);
    expect(reply.text).not.toContain("Fish Fry");
  });
  it.each<[string, Reads]>([
    ["remove the idli", { replaces: "Idli Sambar" }], ["remove the idli", { dish: "idli", change: "remove" }], ["idli hata do", { replaces: "idli" }], ["remove the idli", { change: "remove", dish: "Idli Sambar", quantity: 2 }],
  ])("%j takes out that dish and nothing else %j", async (text, request) => {
    const c = await chat(bengaluru);
    await c.fill(DOSA);
    const menu = (await commerce.get_menu(c.user.id, { restaurant_id: rawDishes.find((d) => d.id === DOSA)!.restaurant_id })).dishes!;
    await c.fill(menu.find((d) => d.name.startsWith("Idli") && d.orderable)!.id, 2);
    const reply = await c.send(text, { intent: "edit_cart", ...request }, ["I could not."]);
    expect(reply.data("options")).toBeUndefined();
    expect(reply.data("preview")?.cart.items).toMatchObject([{ dish_id: DOSA, quantity: 1 }]);
    await c.send("remove the dosa", { intent: "edit_cart", replaces: "Mysore Masala Dosa" });
    expect((await c.cart()).items).toEqual([]);
  });
  it("'add that too' keeps the dish that the card was offered to replace", async () => {
    const c = await chat(bengaluru);
    await c.fill(DOSA);
    const [dish] = (await c.send("swap it for something less spicy", { intent: "edit_cart", compared: "less_spicy" }, ["Have a look."])).data("options")!.dishes;
    await c.send(`add the ${dish.name} too`, { intent: "edit_cart", dish: dish.name });
    expect((await c.cart()).items.map((i) => i.dish_id).sort()).toEqual([DOSA, dish.id].sort());
  });
  it("can add a dish that was offered earlier in the chat", async () => {
    const c = await chat(bengaluru);
    const [dish] = (await c.send("chicken biryani", { dish: "chicken biryani" }, ["Not possible."])).data("options")!.dishes;
    await c.send("hmm", { intent: "other" }, ["Take your time."]);
    await c.send("ok that first one after all", { pick: 1 });
    expect((await c.cart()).items).toMatchObject([{ dish_id: dish.id }]);
  });
  it("changes a count without a second model call when the dish is named loosely", async () => {
    const c = await chat({ ...bengaluru, diet: "nonveg" });
    await c.fill(DOSA);
    expect((await c.send("yes but make it two", { intent: "edit_cart", dish: "masala dosa", quantity: 2 })).modelCalls).toBe(1);
    expect((await c.cart()).items).toMatchObject([{ quantity: 2 }]);
  });
  it("raises the limit only when the user says so", async () => {
    const c = await chat(bengaluru);
    await c.fill(DOSA, 1, 300);
    const refused = await c.send("make it two", { intent: "edit_cart", quantity: 2, wish: "total=5000" });
    expect(refused.text).toContain("₹300");
    expect(await c.cart()).toMatchObject({ total: 272, max_total: 300 });
    const asked = await c.send("increase my limit to 600 and make it two", { intent: "edit_cart", quantity: 2, wish: "total=600" });
    expect(asked.data("question")!.text).toMatch(/₹300 to ₹600/);
    expect(await c.cart()).toMatchObject({ total: 272, max_total: 300 });
    await c.send("yes");
    expect(await c.cart()).toMatchObject({ total: 544, max_total: 600 });
  });
  it("repeats the most frequent past order for 'the usual'", async () => {
    const c = await chat(bengaluru);
    const KADAI = (await commerce.search_restaurants(c.user.id, { query: "kadai paneer", limit: 20 })).restaurants![0].matching_dishes[0].id;
    for (const [dish, name] of [[TOP, "mysore masala dosa"], [TOP, "mysore masala dosa"], [KADAI, "kadai paneer"]]) {
      await c.send(name, { dish: name }, [add(dish), "Added."]);
      await c.send("yes");
    }
    expect(await c.orders()).toHaveLength(3);
    const usual = await c.send("the usual", { intent: "usual" });
    expect(usual.data("preview")?.cart.items).toMatchObject([{ dish_id: TOP, quantity: 1 }]);
    expect(await c.orders()).toHaveLength(3);
  });
});

describe("every card can really be chosen", () => {
  const hyderabad = { diet: "veg", allergens: ["tree_nut"], city: "Hyderabad" };
  const dessert: Reads = { cuisine: "Desserts", wish: "total=150" };

  it("shows no card above the limit, states the cheapest price and asks about the limit", async () => {
    const c = await chat(hyderabad);
    const reply = await c.send("a dessert under 150", dessert, ["Pick one of these."]);
    expect(reply.data("options")).toBeUndefined();
    const { raise } = reply.data("question")!;
    expect(raise!.amount).toBeGreaterThan(150);
    expect(reply.text).toContain(`₹${raise!.amount}`);
    expect(reply.text).toMatch(/no dessert/i);
    // It really is the cheapest: one rupee less and the server finds nothing at that price.
    const below = await commerce.search_restaurants(c.user.id, { max_price: raise!.amount - 1 });
    expect(below.relaxed).toContain("max_price");
  });
  it.each(["yes", "haan kar do", "ok raise it", "Raise my limit to ₹{amount}"])("%j raises the limit and adds that dish", async (words) => {
    const c = await chat(hyderabad);
    const { raise } = (await c.send("a dessert under 150", dessert)).data("question")!;
    const reply = await c.send(words.replace("{amount}", String(raise!.amount)));
    expect(reply.data("preview")?.cart).toMatchObject({ items: [{ dish_id: raise!.dish.id, quantity: 1 }], max_total: raise!.amount });
    expect(await c.orders()).toHaveLength(0);
    await c.send("yes");
    expect(await c.orders()).toHaveLength(1);
  });
  it.each(["ok 280", "make it 280", "under 280 then"])("%j takes the dish that was quoted, with the new limit", async (words) => {
    const c = await chat(hyderabad);
    const { raise } = (await c.send("a dessert under 150", dessert)).data("question")!;
    await c.send(words, { dish: raise!.dish.name });
    expect(await c.cart()).toMatchObject({ items: [{ dish_id: raise!.dish.id, quantity: 1 }], max_total: 280 });
  });
  it("a new limit that is still too low changes nothing", async () => {
    const c = await chat(hyderabad);
    const first = (await c.send("a dessert under 150", dessert)).data("question")!.raise!;
    expect((await c.send("ok 160")).data("question")?.raise).toMatchObject({ dish: first.dish, amount: first.amount });
    expect((await c.cart()).items).toEqual([]);
  });
  it("a fresh request instead of an answer is a fresh request", async () => {
    const c = await chat(hyderabad);
    await c.send("a dessert under 150", dessert);
    const asked = await c.send("Anything vegetarian under 300", { wish: "total=300 +veg" });
    expect(asked.data("question")).toMatchObject({ change: { total: 300 } });
    expect(asked.data("question")!.raise).toBeUndefined(); // no longer about the dessert
    const { dishes } = (await c.send("yes", {}, ["Have a look."])).data("options")!;
    expect(Math.max(...dishes.map((d) => d.price))).toBeLessThanOrEqual(300);
    expect((await c.cart()).items).toEqual([]);
  });
  it("a price for one portion is raised as such, without a limit for the order", async () => {
    const c = await chat(hyderabad);
    const { raise } = (await c.send("2 dishes under 100 each", { quantity: 2, wish: "each=100" })).data("question")!;
    expect(raise).toMatchObject({ each: true, quantity: 2 });
    await c.send("yes");
    expect(await c.cart()).toMatchObject({ items: [{ dish_id: raise!.dish.id, quantity: 2 }], total: raise!.amount * 2, max_total: null });
  });
  it("keeps an agreed limit for the rest of the order", async () => {
    const c = await chat(hyderabad);
    const { raise } = (await c.send("a dessert under 150", dessert)).data("question")!;
    await c.send("yes");
    await commerce.add_to_cart(c.user.id, { dish_id: raise!.dish.id, quantity: 0, mode: "set" }); // removed in the cart panel
    await c.send(raise!.dish.name, { dish: raise!.dish.name }, [add(raise!.dish.id), "Added."]);
    expect(await c.cart()).toMatchObject({ items: [{ dish_id: raise!.dish.id }], max_total: raise!.amount });
  });
  it("a no leaves the limit alone", async () => {
    const c = await chat(hyderabad);
    await c.send("a dessert under 150", dessert);
    await c.send("no", { intent: "decline" });
    expect((await c.cart()).items).toEqual([]);
    const again = await c.send("a dessert", { cuisine: "Desserts" });
    expect(again.data("question")).toBeUndefined(); // it was asked and answered
    expect(again.text).toMatch(/limit of ₹150/);
    expect(again.data("wishes")!.total).toBe(150);
  });

  it.each(["Chennai", "Bengaluru", "Hyderabad", "Pune"])("'make it two' on an empty cart, then a fresh request (%s)", async (city) => {
    const c = await chat({ ...bengaluru, city });
    expect((await c.send("make it two", { intent: "edit_cart", quantity: 2 })).data("question")).toBeDefined();
    const reply = await c.send("Anything vegetarian under 300", { wish: "total=300 +veg" });
    const { items, total } = reply.data("preview")!.cart;
    expect(items).toHaveLength(1);
    expect(total).toBeLessThanOrEqual(300);
    if (items[0].quantity === 1) expect(reply.text).toMatch(/one portion/); else expect(items[0].quantity).toBe(2);
  });
  it("adds one portion when only one fits, even if the model still says two", async () => {
    const c = await chat({ ...bengaluru, city: "Chennai" });
    await c.send("make it two", { intent: "edit_cart", quantity: 2 });
    const offer = (await c.send("what vegetarian food is there under 300?", { intent: "ask", question: "availability", wish: "total=300 +veg" })).data("options")!;
    expect(offer.quantity).toBe(1);
    const [dish] = offer.dishes;
    const reply = await c.send("the first one", { pick: 1 });
    expect(reply.data("preview")?.cart.items).toMatchObject([{ dish_id: dish.id, quantity: 1 }]);
  });
  it("keeps the two when the answer is only a dish", async () => {
    const c = await chat(bengaluru);
    await c.send("make it two", { intent: "edit_cart", quantity: 2 });
    await c.send("mysore masala dosa", WANTS_DOSA);
    expect((await c.cart()).items).toMatchObject([{ dish_id: TOP, quantity: 2 }]);
  });
  it("does not lower a count that this message states", async () => {
    const c = await chat(bengaluru);
    const reply = await c.send("5 mysore masala dosa under 300", { ...WANTS_DOSA, quantity: 5, wish: "total=300" });
    const { raise } = reply.data("question")!;
    expect(raise).toMatchObject({ quantity: 5 });
    expect(raise!.amount % 5).toBe(0);
    await c.send("yes");
    expect(await c.cart()).toMatchObject({ items: [{ dish_id: raise!.dish.id, quantity: 5 }], total: raise!.amount });
  });
  it("does not let the model invent a count", async () => {
    const c = await chat(bengaluru);
    await c.send("mysore masala dosa", WANTS_DOSA, [add(TOP, { quantity: 3 }), "Added."]);
    expect((await c.cart()).items).toMatchObject([{ dish_id: TOP, quantity: 1 }]);
  });

  it.each(["yes", "600", "ok 600 is fine"])("a count above the limit can be agreed to with %j", async (words) => {
    const c = await chat(bengaluru);
    await c.fill(DOSA, 1, 300);
    const refused = await c.send("make it two", { intent: "edit_cart", quantity: 2 });
    expect(refused.data("question")?.raise).toMatchObject({ amount: 544, quantity: 2 });
    expect(await c.cart()).toMatchObject({ total: 272, max_total: 300 });
    await c.send(words, { intent: "other" });
    expect(await c.cart()).toMatchObject({ items: [{ dish_id: DOSA, quantity: 2 }], total: 544, max_total: words === "yes" ? 544 : 600 });
  });

  const wishes: [string, Reads][] = [
    ["add an idli sambar too", { intent: "edit_cart", dish: "idli sambar" }],
    ["add a paneer biryani too", { intent: "edit_cart", dish: "paneer biryani" }],
    ["add a dessert too", { intent: "edit_cart", cuisine: "Desserts" }],
    ["add 2 idli sambar too", { intent: "edit_cart", dish: "idli sambar", quantity: 2 }],
    ["swap it for something less spicy", { intent: "edit_cart", compared: "less_spicy" }],
  ];
  it.each([[300], [500], [900]].flatMap(([limit]) => wishes.map(([text, r]) => [limit, text, r] as const)))("with a dish in the cart and limit %i: %s", async (limit, text, request) => {
    const c = await chat(bengaluru);
    await c.fill(DOSA, 1, limit);
    const reply = await c.send(text, request, ["Have a look."]);
    const offer = reply.data("options");
    const added = reply.data("preview")?.cart;
    if (added) {
      expect(added.items.length).toBe(2); // both, within the limit
      return expect(added.total).toBeLessThanOrEqual(limit);
    }
    if (!offer) return expect(reply.data("question")?.raise?.amount).toBeGreaterThan(limit);
    const history = [...c.messages];
    for (const [i, word] of ["first", "second", "third"].slice(0, offer.dishes.length).entries()) {
      for (const line of (await c.cart()).items) await commerce.add_to_cart(c.user.id, { dish_id: line.dish_id, quantity: 0, mode: "set" });
      await c.fill(DOSA, 1, limit);
      c.messages.splice(0, Infinity, ...history);
      const picked = await c.send(`the ${word} one`, { dish: offer.dishes[i].name });
      expect(picked.data("preview")?.cart.items.map((x) => x.dish_id), offer.dishes[i].name).toContain(offer.dishes[i].id);
    }
  });
});

describe("looking at the order again", () => {
  it.each(["Okay, show me my order again", "show my cart", "what's in my cart?", "mera order dikhao"])("%j shows the preview", async (words) => {
    const c = await chat(bengaluru);
    await c.fill(DOSA, 1, 300);
    const reply = await c.send(words, { intent: "order" }, ["Have a look."]);
    expect(reply.data("options")).toBeUndefined();
    expect(reply.data("preview")?.cart).toMatchObject({ items: [{ dish_id: DOSA, quantity: 1 }], max_total: 300 });
    await c.send("yes");
    expect(await c.orders()).toHaveLength(1);
  });
});

describe("emptying the cart", () => {
  const phrases = ["empty my cart", "clear the cart", "please clear my cart", "can you empty the basket?", "remove everything", "delete everything from my cart", "get rid of it all", "start over",
    "cart khaali kar do", "mera cart khali karo", "sab hata do", "cart saaf kar do", "मेरा कार्ट खाली कर दो", "सब कुछ हटा दो", "कार्ट साफ़ करो"];
  it.each(phrases)("%j always works, whatever the model thinks", async (text) => {
    const c = await chat(bengaluru);
    await c.send("mysore masala dosa under 300", { ...WANTS_DOSA, wish: "total=300" });
    const reply = await c.send(text, { intent: "edit_cart", dish: "Mysore Masala Dosa", replaces: "Mysore Masala Dosa" }, ["No."]);
    expect((await c.cart()).items).toEqual([]);
    expect(reply.data("question")).toBeUndefined();
    expect(reply.text).toMatch(/empty|khaali/);
  });
  it("works for a cart that breaks the diet, and in several dishes", async () => {
    const c = await chat(bengaluru);
    await c.fill(DOSA, 2, 2000);
    await c.fill(await idliBeside(c), 1);
    await c.become({ diet: "jain" });
    await c.send("empty my cart");
    expect((await c.cart()).items).toEqual([]);
  });
  it.each(["don't empty my cart", "why did you empty my cart?", "is my cart empty?", "cart khaali mat karo", "मेरा कार्ट खाली मत करो"])("%j empties nothing", async (text) => {
    const c = await chat(bengaluru);
    await c.fill(DOSA);
    await c.send(text, { intent: "other" }, ["Okay."]);
    expect((await c.cart()).items).toHaveLength(1);
  });
  it("goes on with the rest of the message", async () => {
    const c = await chat(bengaluru);
    await c.fill(DOSA, 3);
    await c.send("empty my cart and order a mysore masala dosa", WANTS_DOSA, [add(TOP), "Added."]);
    expect((await c.cart()).items).toMatchObject([{ dish_id: TOP, quantity: 1 }]);
  });
  it("says so when there is nothing to empty", async () => {
    const c = await chat(bengaluru);
    expect((await c.send("empty my cart")).text).toMatch(/already empty/);
  });
});

describe("a cart that no longer fits the profile", () => {
  async function turnedJain(alsoIdli = false) {
    const c = await chat(bengaluru);
    await c.fill(DOSA);
    if (alsoIdli) await c.fill(await idliBeside(c, true));
    expect((await c.send("show my cart")).data("preview")).toBeDefined();
    await c.become({ diet: "jain" });
    return c;
  }
  it.each(["yes", "show me my order", "review my order"])("%j says that the dish is in the cart and offers to remove it", async (words) => {
    const c = await turnedJain();
    const reply = await c.send(words, { intent: "other" });
    expect(await c.orders()).toHaveLength(0);
    expect(reply.text).toMatch(/Mysore Masala Dosa.* is in your cart.*jain/i);
    expect(reply.data("question")!.text).toMatch(/remove/i);
    expect((await c.cart()).items).toHaveLength(1);
    const done = await c.send("yes");
    expect(done.modelCalls).toBe(0);
    expect((await c.cart()).items).toEqual([]);
    expect(await c.orders()).toHaveLength(0);
  });
  it.each(["yes", "haan", "ok remove it", "हाँ", "{chip}"])("%j to the offer leaves the dishes that fit, with a bill", async (words) => {
    const c = await turnedJain(true);
    const { chips } = (await c.send("yes")).data("question")!;
    const reply = await c.send(words.replace("{chip}", chips[0]));
    expect(reply.data("preview")?.cart.items).toHaveLength(1);
    expect(reply.data("preview")!.cart.items[0].dish_id).not.toBe(DOSA);
    await c.send("yes");
    expect(await c.orders()).toHaveLength(1);
  });
  it("adding another dish leads to the same offer, not to a dead end", async () => {
    const c = await turnedJain();
    const { restaurant_name } = await c.cart();
    const idli = (await commerce.search_restaurants(c.user.id, { query: "idli sambar", restaurant_name: restaurant_name! })).restaurants![0].matching_dishes[0].id;
    const reply = await c.send("order an idli sambar", { dish: "idli sambar" }, [add(idli), "Added Idli Sambar."]);
    expect(reply.data("question")?.text).toMatch(/remove/i);
    const done = await c.send("yes");
    expect(done.data("preview")?.cart.items).toMatchObject([{ dish_id: idli }]);
  });
  it("a no keeps the dish and orders nothing", async () => {
    const c = await turnedJain();
    await c.send("yes");
    await c.send("no", { intent: "decline" });
    expect((await c.cart()).items).toHaveLength(1);
    expect(await c.orders()).toHaveLength(0);
  });
  it("speaks of an allergy too", async () => {
    const dairy = dishWhere((d) => d.veg_type === "veg" && d.allergens.includes("dairy"));
    const c = await chat(bengaluru);
    await c.fill(dairy.id);
    await c.become({ allergens: ["dairy"] });
    const reply = await c.send("show my cart");
    expect(reply.text).toMatch(/in your cart.*dairy/i);
    await c.send("yes");
    expect((await c.cart()).items).toEqual([]);
  });
  it("tells the user if raising the limit loses a dish that no longer fits", async () => {
    const c = await chat(bengaluru);
    await c.fill(DOSA, 1, 300);
    await c.become({ diet: "jain" });
    await c.send("raise my limit to 900", { intent: "edit_cart", wish: "-limit" });
    const reply = await c.send("yes");
    const kept = (await c.cart()).items.length === 1;
    expect(reply.text).toMatch(kept ? /is in your cart/ : /removed Mysore/);
  });
});

describe("words match what happened", () => {
  it("drops a claim about a dish that was not added, or removed", async () => {
    const c = await chat(bengaluru);
    await c.fill(DOSA);
    const reply = await c.send("mysore masala dosa", { ...WANTS_DOSA, intent: "edit_cart", quantity: 1 }, [add(DOSA), "Added Idli Sambar. I removed the old one. I have cancelled your order. Enjoy!"]);
    expect(reply.text).not.toMatch(/Idli|removed|cancelled/);
  });
  it.each([
    ["Swapped it."], ["I took it out of your cart."], ["Your cart is now empty."], ["Maine dosa hata diya."], ["I've updated your cart."],
  ])("drops %j when nothing changed", async (claim) => {
    const c = await chat(bengaluru);
    await c.fill(DOSA);
    expect((await c.send("hmm", { intent: "other" }, [`${claim} Anything else?`])).text).toBe("Anything else?");
  });
});

describe("a limit in Hindi words", () => {
  it.each<[string, number]>([
    ["मुझे तीन सौ से कम में कुछ तीखा खाना चाहिए", 300], ["३०० के अंदर कुछ तीखा", 300], ["3 सौ से कम में कुछ तीखा", 300], ["something spicy under 3 hundred", 300], ["dhai sau ke andar kuch spicy", 250],
  ])("%j reaches the cart", async (text, limit) => {
    const c = await chat(bengaluru);
    expect((await c.send(text, { wish: `total=${limit} spice=spicy` })).data("preview")!.cart.total).toBeLessThanOrEqual(limit);
    expect((await c.cart()).max_total).toBe(limit);
  });
  it("trusts the model for a wording that code cannot read, and keeps that limit", async () => {
    const c = await chat(bengaluru);
    await c.send("teenso se neeche neeche kuch spicy", { wish: "total=300 spice=spicy" });
    expect((await c.cart()).max_total).toBe(300);
  });
});

describe("the price of a swap", () => {
  const milder: Reads = { intent: "edit_cart", compared: "less_spicy" };
  it("prefers a similar price", async () => {
    const c = await chat(bengaluru);
    await c.fill(DOSA);
    const { dishes } = (await c.send("swap it for something less spicy", milder, ["Look."])).data("options")!;
    for (const d of dishes) expect(d.price).toBeLessThanOrEqual(priceOf(DOSA) * 1.1);
  });
  it("says how much more the new dish costs", async () => {
    const c = await chat(bengaluru);
    await c.fill(DOSA);
    const dear = (await commerce.search_restaurants(c.user.id, { query: "paneer butter masala", limit: 20 })).restaurants!.flatMap((x) => x.matching_dishes).find((d) => d.price > priceOf(DOSA))!;
    const reply = await c.send("swap it for paneer butter masala", { intent: "edit_cart", dish: "paneer butter masala", replaces: "Mysore Masala Dosa" }, [
      [{ tool: "swap_dish", input: { old_dish_id: DOSA, new_dish_id: dear.id } }], "Swapped.",
    ]);
    expect((await c.cart()).items).toMatchObject([{ dish_id: dear.id }]);
    expect(reply.text).toContain(`₹${dear.price - priceOf(DOSA)} more`);
  });
});

describe("asking about the order", () => {
  it.each(["review my order", "can I see the bill", "what did I order?", "my order please", "what's my total?", "recap my cart", "मेरा ऑर्डर दिखाओ", "cart dikhao"])("%j shows the bill", async (words) => {
    const c = await chat(bengaluru);
    await c.fill(DOSA);
    const reply = await c.send(words, { intent: "order" });
    expect(reply.data("question")).toBeUndefined();
    expect(reply.data("preview")?.cart.items).toMatchObject([{ dish_id: DOSA }]);
  });
  it("with an empty cart it does not ask what the mood is", async () => {
    const c = await chat(bengaluru);
    expect((await c.send("review my order", { intent: "order" })).data("question")!.text).toMatch(/cart is empty/);
    await c.send("mysore masala dosa", WANTS_DOSA, [add(TOP), "Added."]);
    await c.send("yes");
    expect((await c.send("review my order", { intent: "order" })).text).toMatch(/Your order from .* is placed/);
  });
});

it("writes every amount like the bill does", async () => {
  const c = await chat({ ...bengaluru, budget: 1000 });
  await c.fill(DOSA, 5, 1500);
  const texts = [
    await c.send("make it 10", { intent: "edit_cart", quantity: 10 }), await c.send("yes"), await c.send("yes"),
    await c.send("yes"), await c.send("hmm, is 2720 a lot? I had 12000 for 10 friends", { intent: "other" }, ["That was ₹2720, or Rs. 12000 with 10 friends."]),
  ].flatMap((reply) => [reply.text, reply.data("question")?.text ?? "", ...(reply.data("question")?.chips ?? []), ...(reply.data("preview")?.warnings ?? [])]).join("\n");
  expect(texts).toContain("₹2,720");
  expect(texts).toContain("₹12,000");
  expect(texts).not.toMatch(/(₹|Rs\.? ?)\d{4,}/);
  expect(await c.orders()).toHaveLength(1);
});

describe("a dish from another restaurant", () => {
  const paneer: Reads = { dish: "paneer butter masala" };
  it("says before the choice that a card replaces the dish in the cart, and then does that", async () => {
    const c = await chat(bengaluru);
    await c.fill(DOSA);
    const reply = await c.send("order a paneer butter masala", paneer, [add("D9999"), "You need to remove the dosa first. Clear your cart before adding this."]);
    const { dishes } = reply.data("options")!;
    expect(dishes.every((d) => d.restaurant_id !== rawDishes.find((x) => x.id === DOSA)!.restaurant_id)).toBe(true);
    expect(reply.text).toMatch(/replace.*Mysore Masala Dosa/i);
    expect(reply.text).not.toMatch(/first|before/i);
    await c.send("the first one", { dish: dishes[0].name });
    expect((await c.cart()).items).toMatchObject([{ dish_id: dishes[0].id }]);
  });
  it("with several dishes in the cart, says what the user has to do", async () => {
    const c = await chat(bengaluru);
    await c.fill(DOSA);
    await c.fill(await idliBeside(c));
    const reply = await c.send("order a paneer butter masala", paneer, ["Pick one."]);
    expect(reply.data("options")).toBeUndefined();
    expect(reply.text).toMatch(/one restaurant/);
    expect(reply.text).toMatch(/empty my cart/);
    expect((await c.cart()).items).toHaveLength(2);
  });
});

describe("when the model fails", () => {
  it("still shows the bill if only the answer to a side question fails", async () => {
    const c = await chat(bengaluru);
    await c.send("mysore masala dosa", WANTS_DOSA);
    const reply = await c.send("is it good?", { intent: "ask", question: "other" }, [new AllModelsBusyError(9)]);
    expect(reply.data("preview")?.cart.items).toMatchObject([{ dish_id: TOP, quantity: 1 }]);
  });
  it("passes the error on if nothing was found or done", async () => {
    const c = await chat(bengaluru);
    await expect(c.send("hello", { intent: "other" }, [new AllModelsBusyError(9)])).rejects.toThrow(AllModelsBusyError);
  });
});

it("no model call in any of these turns was offered place_order", () => {
  expect([...new Set(offeredTools)].sort()).toEqual(["get_menu", "search_restaurants"]); // both only read
});
