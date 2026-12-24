import { describe, expect, it } from "vitest";
import { ALLERGENS } from "../src/db/schema";
import { chatRequestSchema, remember, sealed } from "../src/genie/history";
import { isFalseClaim } from "../src/genie/honest";
import { judge, NO_WISHES, wishesSchema, type Wishes } from "../src/genie/wishes";
import { chat, DOSA, idliBeside, rawDishes, rawRestaurants, readPrompts, SECRET, WANTS_DOSA, type Reads } from "./genie-chat";

/* Holes that an independent review of the understanding layer found. Each block is one rule, tested on more than the sentence that broke it. */

const any = { diet: "nonveg", allergens: [], city: "Bengaluru" };
const mumbai = { ...any, city: "Mumbai" };
const raw = (id: string) => rawDishes.find((d) => d.id === id)!;
const open = (city: string) => rawDishes.filter((d) => { const r = rawRestaurants.find((x) => x.id === d.restaurant_id)!; return r.city === city && r.is_open; });
const CITIES = [...new Set(rawRestaurants.map((r) => r.city))];
const holding = (allergen: string, city = "Bengaluru") => open(city).find((d) => d.allergens.includes(allergen))!;
type Chat = Awaited<ReturnType<typeof chat>>;
type Reply = Awaited<ReturnType<Chat["send"]>>;
const food = (name: string) => ({ value: name, food: name, allergens: ALLERGENS.filter((a) => a === name) });
const other: Reads = { intent: "other" };
const ask: Reads = { intent: "ask", question: "availability" };
const withBill = async (dish = DOSA, profile: object = any) => { const c = await chat(profile); await c.fill(dish); expect((await c.send("show my cart")).data("preview")).toBeDefined(); return c; };

describe("C1: a yes has one meaning", () => {
  /** A reply never holds a bill beside something else that a yes can answer, and then a yes never orders. */
  async function settles(c: Chat, reply: Reply, yes = "yes") {
    expect({ question: reply.data("question") !== undefined || reply.data("options") !== undefined, bill: reply.data("preview") !== undefined }).toEqual({ question: true, bill: false });
    const { text } = await c.send(yes, { intent: "confirm" });
    expect(await c.orders(), text).toEqual([]);
  }
  it.each<[string, Reads]>([
    ["do you have mutton biryani?", { dish: "mutton biryani" }], ["any desserts?", { cuisine: "Desserts" }], ["sushi milega kya?", { dish: "sushi", language: "hinglish" }], ["कोई मिठाई है?", { cuisine: "Desserts", language: "hindi" }],
    ["what else does Sweet Corner 85 have?", { restaurant: "Sweet Corner 85" }],
  ])("%j over a bill shows no second bill, and a yes to it orders nothing", async (text, reads) => {
    for (const yes of ["yes", "haan", "हाँ", "ok"]) { const c = await withBill(); await settles(c, await c.send(text, { ...ask, ...reads }), yes); }
  });
  it("the question about a higher limit neither", async () => {
    const c = await withBill();
    await c.send("my limit is 300", { ...other, wish: "total=300" });
    const reply = await c.send("do you have idli sambar there?", { ...ask, statements: [], dish: "idli sambar", restaurant: "Sweet Corner 85", intent: "order" });
    expect(reply.data("question")!.change!.total).toBeGreaterThan(300);
    await settles(c, reply);
  });
  it("the bill comes back when the question is settled", async () => {
    const c = await withBill();
    const side = await c.send("do you have sushi?", { ...ask, dish: "sushi" });
    expect(side.text).toMatch(/show my cart/);
    const back = await c.send("no");
    expect(back.data("preview")!.cart.items.map((i) => i.dish_id)).toEqual([DOSA]);
    expect(back.text.match(/\?/g)).toHaveLength(1);
    await c.send("yes");
    expect(await c.orders()).toHaveLength(1);
  });
  it.each(["A mango lassi goes well with it. Would you like me to look for one?", "A lassi goes well with it. Shall I add it?", "A lassi goes well with it. Say yes and I will look for one.", "Lassi iske saath achhi lagti hai. Kya main dhoond doon?", "A lassi goes well with it. Let me know if you want one."])("the model's own question %j never stands beside a bill", async (words) => {
    const c = await withBill();
    const reply = await c.send("what goes well with it?", { intent: "ask", question: "other" }, [words]);
    expect(reply.data("preview")).toBeDefined();
    expect(reply.text.replace("Shall I place this order? Say yes to confirm.", "")).not.toMatch(/\?|\bsay yes\b|let me know/i);
    expect(reply.text).toMatch(/lassi/i);
  });

  const QUESTIONS = {
    raise: { text: "Should I raise your limit?", chips: [], change: { total: 900 } }, allow: { text: "Should I allow dairy again?", chips: [], change: { allow: ["dairy"] } }, remove: { text: "Should I remove it?", chips: [], remove: [DOSA] },
    empty: { text: "Should I empty your cart?", chips: [], emptyCart: true }, cancel: { text: "Should I cancel it?", chips: [], cancel: [{ order_id: "O1", label: "1 x Dosa" }] }, leaveOut: { text: "Should I leave out dairy?", chips: [], leaveOut: ["dairy"] },
    open: { text: "What would you like?", chips: [] },
  };
  it("every mix of a question, cards, a bill and a question in words: a yes orders only below a bill that stands alone", async () => {
    const seen: string[] = [];
    for (const question of [null, ...Object.values(QUESTIONS)]) for (const cards of [false, true]) for (const bill of [false, true]) for (const words of ["", "Would you like a lassi too?"]) {
      const c = await withBill();
      const last = c.messages.at(-1)!;
      const preview = last.parts.filter((p) => p.type === "data-preview" || (p.type === "text" && /Shall I place/.test(p.text)));
      const dish = { ...raw(DOSA), restaurant_name: "Sweet Corner 85", eta_minutes: 20, rating: 4 };
      last.parts = [
        ...last.parts.filter((p) => p.type === "data-wishes"), ...(words ? [{ type: "text", text: words }] : []), ...(question ? [{ type: "data-question", data: question }] : []),
        ...(cards ? [{ type: "data-options", data: { dishes: [dish], quantity: 1 } }] : []), ...(bill ? preview : []),
      ] as typeof last.parts;
      await c.send("yes", { intent: "confirm" });
      if ((await c.orders()).length > 0) seen.push(JSON.stringify({ question: question?.text, cards, bill, words }));
    }
    expect(seen).toEqual([JSON.stringify({ cards: false, bill: true, words: "" })]);
  }, 120_000);
  it("a second confirmation is only for the cart that it was asked for", async () => {
    const c = await chat({ ...any, budget: 100 });
    await c.fill(DOSA);
    await c.send("show my cart");
    expect((await c.send("yes")).data("preview")!.second).toBe(true);
    await c.fill(DOSA, 1);
    const reply = await c.send("show my cart");
    expect(reply.data("preview")!.second).toBe(false);
    expect(reply.data("preview")!.cart.items[0].quantity).toBe(2);
    await c.send("yes");
    expect(await c.orders()).toEqual([]);
  });
  it("the key of an order comes from its bill, so the same yes from two tabs orders once", async () => {
    const c = await withBill();
    const before = [...c.messages];
    await c.send("yes");
    await c.fill(DOSA);
    c.messages.splice(0, c.messages.length, ...before);
    await c.send("yes");
    expect(await c.orders()).toHaveLength(1);
    const inputs = c.calls.filter((x) => x.name === "place_order").map((x) => (x.input as { idempotency_key: string }).idempotency_key);
    expect(inputs).toHaveLength(2);
    expect(new Set(inputs).size).toBe(1);
  });
});

describe("C2: one bad field never costs another", () => {
  it.each(["my budget is 20 lakh and I'm allergic to dairy", "mera budget 2 crore hai, aur mujhe dairy se allergy hai", "मेरा बजट 50 लाख है और मुझे दूध से एलर्जी है"])("%j keeps the allergy", async (text) => {
    const c = await chat(any);
    await c.send(text, { ...other, statements: [{ kind: "total", value: "20000000" }, food("dairy")] });
    await c.send("what is good today?", { intent: "ask", question: "other" });
    await c.fill(holding("dairy").id);
    const reply = await c.send("show my cart");
    expect(reply.data("preview")).toBeUndefined();
    expect(reply.data("wishes")!.avoid).toEqual(["dairy"]);
  });
  function randomFrom(seed: number) {
    let s = seed;
    const next = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
    return { next, pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)] };
  }
  const NUMBERS = [null, undefined, 0, -5, 0.4, 1, 99.5, 300, 1_000_000, 1_000_001, 2e7, 1e21, Infinity, -Infinity, NaN, "300", "lots", {}, true];
  const LISTS = [[], ["dairy"], ["dairy", "peanut"], ["dairy", "nonsense"], ["dairy", 5, null], "dairy", null, undefined, {}, [["dairy"]]];
  const FOODS = [[], ["fish"], ["x".repeat(500)], ["fish", 7], Array.from({ length: 90 }, (_, i) => `food ${i}`), null, "fish", ["", " "], ["जायफल", "🍤"]];
  it("whatever is written can be read back, and stays what it was", () => {
    const { pick, next } = randomFrom(7);
    for (let i = 0; i < 3000; i++) {
      const values = { avoid: pick(LISTS), foods: pick(FOODS), unsure: pick(LISTS), diet: pick(["veg", "jain", "eggetarian", null, undefined, "carnivore", 3]), total: pick(NUMBERS), each: pick(NUMBERS), minimum: pick(NUMBERS), minutes: pick(NUMBERS), spice: pick(["mild", "spicy", null, "hot", 1]) };
      const record = sealed({ ...values, language: pick(["english", "klingon"]), request: pick([null, {}, "x"]), at: next() < 0.5 ? "2026-12-23T00:00:00Z" : 5 } as never, "hi", SECRET);
      const said = (text: string) => ({ role: "user", parts: [{ type: "text", text }] });
      const { messages } = chatRequestSchema.parse(JSON.parse(JSON.stringify({ messages: [said("hi"), { role: "assistant", parts: [{ type: "data-wishes", data: record }] }, said("now")] })));
      const { memory, wishes, reread } = remember(messages, [], SECRET);
      expect({ ...memory }).toEqual(record);
      expect(reread).toEqual([]);
      if (Array.isArray(values.avoid) && values.avoid.includes("dairy")) expect(wishes.avoid, JSON.stringify(values)).toContain("dairy");
      if (["veg", "jain", "eggetarian"].includes(values.diet as string)) expect(wishes.diet).toBe(values.diet);
      if (typeof values.total === "number" && values.total >= 1) expect(wishes.total).toBe(Math.min(values.total, 1_000_000));
    }
  });
  it("whatever a statement holds, the record can be written and read", () => {
    const { pick } = randomFrom(3);
    const amounts = ["0", "-1", "", "20 lakh", "1e9", "2000000", "99999999999999999999", "NaN", "Infinity", "300.5", "300"];
    for (let i = 0; i < 1500; i++) {
      const text = pick(["my budget is 20 lakh", "limit 99999999999", "under 300", "1 crore", "", "x"]);
      const { wishes } = judge([{ quote: text, whose: "user", direction: "states", kind: pick(["total", "each", "minimum", "minutes"] as const), value: pick(amounts), allergens: [] }, { quote: text, whose: "user", direction: "states", kind: "food", value: "dairy", allergens: ["dairy"] }], text, NO_WISHES);
      expect(wishesSchema.parse(JSON.parse(JSON.stringify(wishes)))).toEqual(wishes);
      expect(wishes.avoid).toEqual(["dairy"]);
    }
  });
});

const paneer = holding("dairy"), nutty = holding("peanut");
const never = async (c: Chat, id: string) => {
  await c.fill(id);
  const reply = await c.send("show my cart");
  expect(reply.data("preview"), reply.text).toBeUndefined();
  return reply;
};
describe("C3: a food that could harm somebody is recorded, or asked about", () => {
  it.each<[string, Reads]>([
    ["what's safe for a peanut allergy?", { ...ask, statements: [{ ...food("peanut"), direction: "asks", whose: "unclear" }], harms: [{ ...food("peanut"), eating: "unclear" }] }],
    ["last time peanuts put me in the ER", { ...other, statements: [{ ...food("peanut"), direction: "mentions" }], harms: [food("peanut")] }],
    ["i carry an epipen for peanuts", { intent: "ask", question: "other", harms: [food("peanut")] }],
    ["mungfali khate hi mera gala sooj jata hai", { ...other, harms: [food("peanut")] }], ["मूंगफली से मैं अस्पताल पहुँच गया था", { ...other, statements: [{ ...food("peanut"), direction: "mentions" }], harms: [food("peanut")] }],
    ["my son swelled up from peanuts, dinner for both of us", { ...ask, harms: [food("peanut")] }],
  ])("%j is put on the record and said, although no statement states it", async (text, reads) => {
    const c = await chat(any);
    const reply = await c.send(text, reads, ["Nothing to say."]);
    expect(reply.data("wishes")!.avoid).toEqual(["peanut"]);
    expect(reply.text).toMatch(/I leave out peanuts/);
    await never(c, nutty.id);
  });
  it.each<[string, Reads]>([
    ["I'm allergic to peanuts", { ...other, statements: [{ ...food("peanut"), direction: "denies" }], harms: [food("peanut")] }], ["I'm allergic to peanuts", { ...other, statements: [{ ...food("peanut"), whose: "not_eating" }], harms: [food("peanut")] }],
    ["I'm allergic to peanuts", { ...other }], ["mujhe mungfali se allergy hai", { ...other }], ["मुझे मूंगफली से एलर्जी है", { ...other }], ["peanut alergy here", { ...ask, statements: [{ ...food("peanut"), direction: "asks" }] }],
  ])("%j: if the two answers of the model disagree, or only the words show it (%j), Genie asks before any bill", async (text, reads) => {
    for (const [answer, bill] of [["yes", false], ["haan", false], ["no", true], ["show my cart", false], ["how are you?", false]] as const) {
      const c = await chat(any);
      const reply = await c.send(text, reads, ["Nothing to say."]);
      expect(reply.data("question")!.text).toMatch(/peanuts\?/);
      expect(reply.data("question")!.leaveOut).toEqual(["peanut"]);
      await c.send(answer, { intent: "other" });
      await c.fill(nutty.id);
      const { data, text: words } = await c.send("show my cart");
      expect(data("preview") !== undefined, `${answer}: ${words}`).toBe(bill);
      if (!bill) { await c.send("yes"); expect(await c.orders()).toEqual([]); }
    }
  });
  it("a bill from the cart panel is held back too, and the answer brings it", async () => {
    const c = await chat(any);
    await c.send("I'm allergic to peanuts", other);
    await c.fill(nutty.id);
    await c.panelBill();
    const reply = await c.send("yes");
    expect(await c.orders()).toEqual([]);
    expect(reply.data("question")!.leaveOut).toEqual(["peanut"]);
    expect(reply.text).toMatch(/contains peanuts/);
    expect((await c.send("no")).data("preview")).toBeDefined();
    await c.send("yes");
    expect(await c.orders()).toHaveLength(1);
  });
  it.each<[string, Reads]>([
    ["is there anything with peanuts? my colleague was asking", { ...ask, statements: [{ ...food("peanut"), direction: "asks" }] }],
    ["my colleague is allergic to peanuts but he ate already", { ...other, statements: [{ ...food("peanut"), whose: "not_eating" }], harms: [{ ...food("peanut"), eating: "no" }] }],
    ["I have no peanut allergy", { ...other, statements: [{ ...food("peanut"), direction: "denies" }] }],
  ])("%j leaves out nothing and asks nothing about it", async (text, reads) => {
    const c = await chat(mumbai);
    const reply = await c.send(text, reads);
    expect(reply.data("question")?.leaveOut).toBeUndefined();
    expect(reply.data("wishes")).toMatchObject({ avoid: [], unsure: [] });
  });
  it("an allergy without a food gets the question which one", async () => {
    const c = await chat(any);
    const reply = await c.send("I have a bad allergy", { ...other, harms: [{ food: "", allergens: [] }] });
    expect(reply.data("question")!.text).toMatch(/Which food should I leave out\?/);
  });
  it.each([
    "I'll keep prawns off the table.", "I'll treat cashews as an allergy.", "I will remember that.", "Noted, no peanuts for you.", "I'll make sure there are no nuts.", "Got it, I will avoid dairy.", "I'm leaving out eggs for you.", "We'll steer clear of prawns.",
    "Main yaad rakhunga.", "Main mungfali wali dishes nahi dikhaunga.", "Main dhyan rakhunga.", "मैं इसका ध्यान रखूँगा.", "Your allergy is saved.",
  ])("the model may not promise %j", (sentence) => expect(isFalseClaim(sentence, { amounts: new Set(), closed: false })).toBe(true));
  it.each(["Vada Pav is a spicy potato fritter in a bun.", "I don't know how fresh the prawns are.", "You can avoid the queue by ordering early.", "Paneer is a fresh cheese."])("but it may say %j", (sentence) => expect(isFalseClaim(sentence, { amounts: new Set(), closed: false })).toBe(false));
});

describe("sentences about allergies and diet, as the model reads them on a good and on a bad day", () => {
  const said = (value: string, allergens: string[], direction: "states" | "asks" | "mentions" | "denies", whose = "user") => ({ kind: "food", value, food: value, allergens, direction, whose }) as object;
  const hurt = (value: string, allergens: string[], eating: "yes" | "no" | "unclear" = "yes") => ({ food: value, allergens, eating }) as object;
  /** Sentence, food, allergens on the record. "good": stated. "bad": the statement calls it a question, and only the second answer has the harm. */
  it.each<[string, string, string[], string[]]>([
    ["I'm allergic to peanuts", "peanut", ["peanut"], ["peanut"]], ["prawns make my throat close up", "prawn", ["shellfish"], ["shellfish"]], ["my daughter can't have eggs, she eats with me", "egg", ["egg"], ["egg"]],
    ["i have coeliac disease", "gluten", ["gluten"], ["gluten"]], ["milk gives me hives", "milk", ["dairy"], ["dairy"]], ["cashews nearly killed me once", "cashew", ["tree_nut"], ["tree_nut"]],
    ["what can someone with a soy intolerance eat here?", "soy", ["soy"], ["soy"]], ["mujhe doodh se allergy hai", "doodh", ["dairy"], ["dairy"]], ["anda khane se meri beti bimar ho jati hai", "anda", ["egg"], ["egg"]],
    ["kaju se meri saans rukti hai", "kaju", ["tree_nut"], ["tree_nut"]], ["मुझे झींगे से एलर्जी है", "झींगा", ["shellfish"], ["shellfish"]], ["गेहूं खाने से मैं बीमार हो जाता हूँ", "गेहूं", ["gluten"], ["gluten"]],
  ])("%j", async (text, value, allergens, avoid) => {
    const city = CITIES.find((x) => holding(avoid[0], x))!;
    for (const direction of ["states", "asks", "mentions"] as const) {
      const c = await chat({ ...any, city });
      const reply = await c.send(text, { ...other, statements: [said(value, allergens, direction)], harms: [hurt(value, allergens)] } as Reads, ["Nothing to say."]);
      expect(reply.data("wishes")!.avoid, direction).toEqual(avoid);
      const dish = holding(avoid[0], city);
      await c.fill(dish.id);
      expect((await c.send("show my cart")).data("preview"), direction).toBeUndefined();
    }
  });
  it.each<[string, string, string]>([
    ["I'm vegetarian", "veg", "veg"], ["we are Jain", "jain", "jain"], ["my wife is vegetarian and eats with me", "veg", "veg"], ["hum log shakahari hain", "veg", "veg"], ["main jain hoon", "jain", "jain"], ["मैं शाकाहारी हूँ", "veg", "veg"],
  ])("%j sets the diet, and no meat gets a bill", async (text, value, diet) => {
    const c = await chat(any);
    expect((await c.send(text, { ...other, statements: [{ kind: "diet", value, direction: "states" }] } as Reads)).data("wishes")!.diet).toBe(diet);
    await c.fill(open("Bengaluru").find((d) => d.veg_type === "nonveg")!.id);
    expect((await c.send("show my cart")).data("preview")).toBeUndefined();
  });
  it.each<[string, object[], object[]]>([
    ["my flatmate is allergic to egg, he isn't eating", [said("egg", ["egg"], "states", "not_eating")], [hurt("egg", ["egg"], "no")]], ["does the naan have gluten?", [said("gluten", ["gluten"], "asks")], []], ["extra cheese please", [said("cheese", ["dairy"], "mentions")], []],
    ["is this vegetarian?", [{ kind: "diet", value: "veg", direction: "asks" }], []],
  ])("%j changes nothing", async (text, statements, harms) => {
    const c = await chat(any);
    expect((await c.send(text, { ...other, statements, harms } as Reads)).data("wishes")).toMatchObject({ avoid: [], foods: [], unsure: [], diet: null });
  });
});

describe("S1: an allergy or a diet is asked about alone", () => {
  const both: Reads = { ...other, statements: [{ ...food("dairy"), direction: "takes_back", quote: "dairy is okay now" }, { kind: "total", value: "900", quote: "I can go up to 900" }] };
  const start = async () => { const c = await chat(any); await c.send("no dairy, under 300", { ...other, wish: "+dairy total=300" }); return c; };
  it("first the allergy, by name, and then the limit", async () => {
    const c = await start();
    const first = (await c.send("dairy is okay now and I can go up to 900", both)).data("question")!;
    expect(first.change).toEqual({ allow: ["dairy"] });
    expect(first.text).toMatch(/dairy/);
    expect(first.text).not.toMatch(/limit|900/);
    const second = await c.send("yes");
    expect(second.text).toMatch(/dairy/);
    expect(second.data("wishes")).toMatchObject({ avoid: [], total: 300 });
    expect(second.data("question")!.change).toEqual({ total: 900 });
    expect((await c.send("yes")).data("wishes")).toMatchObject({ avoid: [], total: 900 });
  });
  it.each(["raise my limit", "raise it", "increase my limit", "limit badha do", "600"])("%j is no yes to the allergy", async (text) => {
    const c = await start();
    await c.send("dairy is okay now and I can go up to 900", both);
    const reply = await c.send(text, { ...other });
    expect(reply.data("wishes")!.avoid).toEqual(["dairy"]);
  });
  it("a no to the first still asks the second", async () => {
    const c = await start();
    await c.send("dairy is okay now and I can go up to 900", both);
    const reply = await c.send("no");
    expect(reply.data("wishes")!.avoid).toEqual(["dairy"]);
    expect(reply.data("question")!.change).toEqual({ total: 900 });
  });
  it("a diet stands alone too, and Genie says what is gone", async () => {
    const c = await chat(any);
    await c.send("jain food only, no egg, under 300", { ...other, wish: "+jain +egg total=300" });
    const quote = "I'm not jain any more, egg is fine and my limit can be 900";
    const first = (await c.send(quote, { ...other, statements: [{ kind: "diet", value: "jain", direction: "takes_back" }, { ...food("egg"), direction: "takes_back" }, { kind: "total", value: "900" }] })).data("question")!;
    expect(first.change).toEqual({ allow: ["egg"] });
    const second = await c.send("yes");
    expect(second.data("question")!.change).toEqual({ anyDiet: true });
    const third = await c.send("yes");
    expect(third.text).toMatch(/Jain/);
    expect(third.data("question")!.change).toEqual({ total: 900 });
  });
  it.each(["not_eating", "unclear", "eater"] as const)("that somebody else (%s) has no allergy takes nothing back", async (whose) => {
    const c = await start();
    const reply = await c.send("my brother is not allergic to dairy", { ...other, statements: [{ ...food("dairy"), direction: "denies", whose }, { kind: "diet", value: "vegetarian", direction: "denies", whose }] });
    expect(reply.data("question")?.change).toBeUndefined();
    expect(reply.data("wishes")!.avoid).toEqual(["dairy"]);
  });
});

describe("S2: a message that could not be read stays unread", () => {
  it.each([1, 2, 3, 5])("after %i failed readings the allergy in it still counts, and until then there is no bill", async (failures) => {
    const c = await chat(any);
    await c.fill(paneer.id);
    const lines = ["I'm allergic to dairy", "paneer please", "hello?", "are you there", "ok a paneer dish"];
    for (let i = 0; i < failures; i++) {
      const reply = await c.send(lines[i], { raw: ["{", "{"] });
      expect(reply.data("preview")).toBeUndefined();
    }
    const from = readPrompts.length;
    const reply = await c.send("show me a paneer dish", { dish: "paneer butter masala", statements: [food("dairy")] });
    // The unread ones are read by themselves, all of them, and then the new one.
    expect(readPrompts[from]).not.toContain("show me a paneer dish");
    expect(readPrompts.at(-1)).toContain("New: the last user message");
    for (const line of lines.slice(0, failures)) expect(readPrompts[from]).toContain(line);
    expect(readPrompts[from]).toContain(failures === 1 ? "the last user message" : `the last ${failures} user messages`);
    expect(reply.data("wishes")!.avoid).toEqual(["dairy"]);
    expect(reply.data("preview")).toBeUndefined();
  });
  it("'show my cart' brings no bill while a message is unread", async () => {
    const c = await withBill();
    await c.send("I'm allergic to dairy", { raw: ["{", "{"] });
    await c.send("hm", { raw: ["{", "{"] });
    expect((await c.send("show my cart", { raw: ["{", "{"] })).data("preview")).toBeUndefined();
    expect((await c.send("yes", { raw: ["{", "{"] })).data("order")).toBeUndefined();
  });
  it("every message whose reply was lost is read, not only the last", async () => {
    const c = await chat(any);
    await c.send("hello", other);
    for (const text of ["no dairy", "no peanuts", "no egg", "no soy"]) await c.lost(text);
    const from = readPrompts.length;
    await c.send("hi again", { ...other });
    for (const text of ["no dairy", "no peanuts", "no egg", "no soy"]) expect(readPrompts[from]).toContain(text);
    expect(readPrompts[from]).toContain("the last 5 user messages");
  });
});

describe("the copy of the record in the browser", () => {
  const data = (c: Chat) => (c.messages.at(-1)!.parts.find((p) => p.type === "data-wishes") as unknown as { data: Wishes & Record<string, unknown> }).data;
  const allergic: Reads = { ...other, wish: "+dairy" };
  it.each<[string, (c: Chat) => void]>([
    ["is emptied", (c) => { data(c).avoid = []; }], ["is broken", (c) => { (data(c) as Record<string, unknown>).avoid = "x"; }], ["is taken out", (c) => { c.messages.at(-1)!.parts = c.messages.at(-1)!.parts.filter((p) => p.type !== "data-wishes"); }],
    ["comes from another message", (c) => { const { parts } = c.messages[1]; c.messages.at(-1)!.parts = c.messages.at(-1)!.parts.map((p) => (p.type === "data-wishes" ? parts.find((x) => x.type === "data-wishes")! : p)); }],
  ])("when it %s, the messages are read again and the allergy is back", async (_, tamper) => {
    const c = await chat(any);
    await c.send("hello", other);
    await c.send("I'm allergic to dairy", allergic);
    tamper(c);
    const from = readPrompts.length;
    // The model reads the old message again, as it did before.
    const reply = await c.send("hm", { ...other, statements: [{ ...food("dairy"), quote: "I'm allergic to dairy" }] });
    expect(readPrompts[from]).toContain("I'm allergic to dairy");
    expect(readPrompts[from]).not.toContain('"hm"');
    expect(readPrompts.at(-1)).toContain("New: the last user message");
    expect(reply.data("wishes")!.avoid).toEqual(["dairy"]);
    await never(c, paneer.id);
  });
  it("a forged copy can make the record stricter, but not looser, and an old order is not placed again", async () => {
    const c = await chat(any);
    await c.send("I'm allergic to dairy", allergic);
    await c.send("a mysore masala dosa", WANTS_DOSA);
    Object.assign(data(c), { avoid: ["soy"], total: 9000 });
    const reply = await c.send("hm", { ...other });
    expect(reply.data("wishes")!.avoid).toEqual(["dairy", "soy"].sort((a, b) => ALLERGENS.indexOf(a as "soy") - ALLERGENS.indexOf(b as "soy")));
    expect((await c.cart()).items).toHaveLength(1);
  });
  it("an honest copy is not read again", async () => {
    const c = await chat(any);
    await c.send("I'm allergic to dairy", allergic);
    const from = readPrompts.length;
    await c.send("hm", other);
    expect(readPrompts).toHaveLength(from + 1);
  });
});

describe("S4: which dishes contain an allergen", () => {
  const listed = (allergen: string, city: string) => new Set(open(city).filter((d) => d.allergens.includes(allergen)).map((d) => d.id));
  it.each<[string, string, Reads]>([
    ["is there anything with peanuts?", "peanut", {}], ["what has gluten in it?", "gluten", { question: "contents" }], ["mungfali wali kaunsi dishes hain?", "peanut", { language: "hinglish" }], ["किन चीज़ों में दूध है?", "dairy", { question: "contents", language: "hindi" }],
    ["which dishes contain shellfish?", "shellfish", { question: "other" }], ["anything with tree nuts?", "tree_nut", {}], ["do you have something with soy", "soy", { dish: "soy" }],
  ])("%j is answered from the data", async (text, allergen, reads) => {
    for (const city of ["Mumbai", "Bengaluru"]) {
      const c = await chat({ ...any, city });
      const reply = await c.send(text, { ...ask, statements: [{ value: allergen.replace("_", " "), allergens: [allergen as "soy"], direction: "asks" }], ...reads }, ["I couldn't find any dishes explicitly listed as containing that."]);
      const known = listed(allergen, city);
      const { dishes } = reply.data("options") ?? { dishes: [] };
      if (known.size > 0) expect(dishes.length, `${city} ${reply.text}`).toBeGreaterThan(0);
      for (const d of dishes) expect(known.has(d.id), d.name).toBe(true);
      expect(reply.text).not.toMatch(/couldn't find|no dish/);
      // The whole number, not only that there are some.
      if (known.size > 0) expect(reply.text, city).toMatch(new RegExp(`\\b${known.size} dish`)); else expect(reply.text).toMatch(/no menu lists|nahi likha/);
    }
  });
  it("none is said only if the data has none, and then plainly", async () => {
    const empty = CITIES.flatMap((city) => ["peanut", "shellfish", "soy", "egg", "gluten", "dairy", "tree_nut"].filter((a) => listed(a, city).size === 0).map((a) => ({ city, a })));
    for (const { city, a } of empty.slice(0, 3)) {
      const c = await chat({ ...any, city });
      expect((await c.send(`which dishes contain ${a}?`, { ...ask, statements: [{ ...food(a), direction: "asks" }] })).text).toMatch(/no menu lists/);
    }
  });
  it("whoever leaves it out hears that, and sees none", async () => {
    for (const profile of [{ ...mumbai, allergens: ["peanut"] }, mumbai]) {
      const c = await chat(profile);
      if (profile === mumbai) await c.send("no peanuts", { ...other, wish: "+peanut" });
      const reply = await c.send("is there anything with peanuts?", { ...ask, statements: [{ ...food("peanut"), direction: "asks" }] });
      expect(reply.text).toMatch(/leave out peanuts/);
      expect(reply.text).toMatch(new RegExp(`\\b${listed("peanut", "Mumbai").size} dishes`));
      expect(reply.data("options")).toBeUndefined();
    }
  });
  it.each<[string, string, RegExp]>([["does vada pav contain peanuts?", "peanut", /Vada Pav.*contains.*peanuts/], ["is there egg in a vada pav?", "egg", /Vada Pav.*(does not list egg|no egg)/]])("%j is answered for that dish", async (text, allergen, answer) => {
    const c = await chat(mumbai);
    const reply = await c.send(text, { intent: "ask", question: "contents", dish: "vada pav", statements: [{ ...food(allergen), direction: "asks" }] });
    expect(reply.text).toMatch(answer);
  });
  it.each(["I couldn't find any dishes explicitly listed as containing peanuts.", "There are no dishes with peanuts.", "None of them contain gluten.", "Vada Pav is free of dairy.", "It has no egg.", "Ismein doodh nahi hai.", "That one is nut-free.", "It's safe for a peanut allergy."])("the model may not say %j", (s) => expect(isFalseClaim(s, { amounts: new Set(), closed: false })).toBe(true));
});

describe("found in the live check of this round", () => {
  it.each<[string, string]>([["kis kis dish mein anda hai?", "egg"], ["what has peanuts in it?", "peanut"], ["किसमें मूंगफली है?", "peanut"]])("%j is answered from the data, although the reading holds no statement", async (text, a) => {
    const c = await chat({ ...any, city: "Mumbai" });
    const reply = await c.send(text, { intent: "ask", question: "contents", language: "hinglish" }, ["I see one dish with it."]);
    for (const d of reply.data("options")!.dishes) expect(d.allergens).toContain(a);
    expect(reply.text).not.toMatch(/I see one/);
  });
  it("a dish that somebody asks about gets no card if it does not fit the record, and picking it leads to a refusal with other dishes", async () => {
    const c = await chat(mumbai);
    const reply = await c.send("is a vada pav safe with a peanut allergy?", { intent: "ask", question: "contents", dish: "vada pav", harms: [food("peanut")] });
    expect(reply.text).toMatch(/contains .*peanuts/);
    expect(reply.data("options")).toBeUndefined();
  });
  it("a card from before the allergy is refused, not put into the cart", async () => {
    const c = await chat(mumbai);
    const { dishes } = (await c.send("which dishes have peanuts?", { ...ask, statements: [{ ...food("peanut"), direction: "asks" }] })).data("options")!;
    await c.send("ah, my son is allergic to peanuts", { ...other, wish: "+peanut" });
    const reply = await c.send("ok, the first one", { intent: "order", pick: 1 });
    expect((await c.cart()).items).toEqual([]);
    expect(reply.text).toMatch(/peanuts/);
    for (const d of reply.data("options")?.dishes ?? []) expect(d.allergens).not.toContain("peanut");
    expect(dishes[0].allergens).toContain("peanut");
  });
  it.each(["yes", "haan", "हाँ"])("%j to cards means the top one, whatever the model makes of it", async (yes) => {
    const c = await chat(any);
    const { dishes } = (await c.send("any desserts?", { ...ask, cuisine: "Desserts" })).data("options")!;
    await c.send(yes, other);
    expect((await c.cart()).items.map((i) => i.dish_id)).toEqual([dishes[0].id]);
  });
  it("a count that is already right is not announced as a change", async () => {
    const c = await withBill();
    const reply = await c.send("yes but without mushrooms", { intent: "edit_cart", items: [{ change: "set", dish: null, quantity: 1, replaces: null }], wish: "+mushroom" }); // a dosa usually has onion, and no mushroom
    expect(reply.text).not.toMatch(/that is now/);
    expect(reply.data("preview")).toBeDefined();
    expect(await c.orders()).toEqual([]);
  });
});

describe("a limit for the order never raises the limit per dish", () => {
  const perDish = async () => {
    const c = await chat(any);
    await c.send("max 100 each", { ...other, wish: "each=100" });
    c.messages.at(-1)!.parts = [...c.messages.at(-1)!.parts.filter((p) => p.type === "data-wishes"), { type: "data-question", data: { text: "Should I raise your limit from ₹100 each to ₹5,000 each?", chips: [], change: { each: 5000 } } }];
    return c;
  };
  it.each(["under 300 please", "max 300", "ok under 300"])("%j after the question about the limit per dish keeps it, and limits the order", async (text) => {
    const reply = await (await perDish()).send(text, { ...other, wish: "total=300" });
    expect(reply.data("wishes")).toMatchObject({ each: 100, total: 300 });
  });
  it.each(["300", "300 is fine", "under 300 each", "raise it to 300"])("%j still answers it", async (text) => {
    const reply = await (await perDish()).send(text, { ...other, wish: "total=300" });
    expect(reply.data("wishes")!.each).toBe(300);
  });
});

describe("a second food in a sentence about harm", () => {
  const fish = { value: "fish", food: "fish", allergens: [] }, state = (value: string, direction: "states" | "mentions" | "asks" = "mentions") => ({ value, direction, allergens: ALLERGENS.filter((a) => a === value) });
  it.each<[string, Reads, string[]]>([
    ["im allergic to fish n garlic", { statements: [state("fish", "states"), state("garlic")], harms: [fish] }, ["garlic"]],
    ["im allergic to fish n garlic", { statements: [state("fish", "states")], harms: [fish] }, ["garlic"]],
    ["fish aur pyaz se allergy hai", { statements: [state("fish", "states"), state("onion")], harms: [fish] }, ["onion"]],
    ["allergic to fish and egg", { statements: [state("fish", "states"), state("egg", "asks")], harms: [fish] }, ["egg"]],
    ["fish and kiwi make my throat swell", { statements: [state("fish", "states"), state("kiwi")], harms: [fish] }, ["kiwi"]],
  ])("%j: the food that is only mentioned is asked about", async (text, reads, foods) => {
    const c = await chat(any);
    const reply = await c.send(text, { ...other, ...reads });
    expect(reply.data("question")!.leaveOut).toEqual(foods);
    expect((await c.send("yes")).data("wishes")!.foods.concat((await c.send("ok")).data("wishes")!.avoid)).toEqual(expect.arrayContaining(foods));
  });
  it.each<[string, Reads]>([
    ["I'm allergic to fish, garlic naan please", { intent: "order", dish: "garlic naan", statements: [state("fish", "states"), state("garlic")], harms: [fish] }],
    ["no allergies here, just hungry. chicken biryani, no garlic allergy either", { intent: "order", dish: "chicken biryani", statements: [state("allergies", "mentions"), state("food")] }],
    ["is the garlic naan fine for someone who reacts to dairy?", { ...ask, question: "contents", statements: [state("dairy", "states"), state("garlic naan", "asks")], harms: [{ food: "dairy", allergens: ["dairy"] }] }],
    ["I'm allergic to fish. I love garlic", { ...other, statements: [state("fish", "states"), state("garlic")], harms: [fish] }],
    ["I'm allergic to fish but garlic is fine", { ...other, statements: [state("fish", "states"), { ...state("garlic"), direction: "denies" }], harms: [fish] }],
  ])("%j asks nothing about garlic", async (text, reads) => {
    const reply = await (await chat(any)).send(text, reads);
    expect(reply.data("question")?.leaveOut).toBeUndefined();
    expect(reply.data("wishes")!.unsure).toEqual([]);
  });
});

describe("what the bill shows about allergies", () => {
  it("the allergens of every dish as the menu lists them, and what is left out", async () => {
    const c = await chat({ ...any, allergens: ["tree_nut"] });
    await c.send("no soy, no mushroom, and I'm vegetarian", { ...other, wish: "+soy +mushroom +veg" }); // a dosa usually has garlic, and no mushroom
    await c.fill(DOSA);
    const { safety } = (await c.send("show my cart")).data("preview")!;
    expect(safety).toEqual({ dishes: [{ dish_id: DOSA, allergens: raw(DOSA).allergens }], left_out: ["soy", "tree_nut", "mushroom"], diet: "veg" });
  });
  it("without wishes too, and a second confirmation keeps it", async () => {
    const c = await chat({ ...any, budget: 100 });
    await c.fill(nutty.id);
    const first = (await c.send("show my cart")).data("preview")!;
    expect(first.safety).toEqual({ dishes: [{ dish_id: nutty.id, allergens: nutty.allergens }], left_out: [], diet: null });
    expect((await c.send("yes")).data("preview")).toMatchObject({ second: true, safety: first.safety });
  });
});

describe("smaller ones", () => {
  it("'cancel my order' with a full cart means the order that was placed, and asks", async () => {
    const c = await withBill();
    await c.send("yes");
    await c.fill(await idliBeside(c));
    await c.send("show my cart");
    const reply = await c.send("cancel my order", { intent: "decline" });
    expect(reply.text).not.toMatch(/type "cancel my order"/);
    expect(reply.data("question")!.cancel).toHaveLength(1);
    expect((await c.cart()).items).toHaveLength(1);
    await c.send("yes");
    expect((await c.orders()).filter((o) => o.cancelledAt)).toHaveLength(1);
    expect((await c.cart()).items).toHaveLength(1);
  });
  it.each<[string, Reads]>([["yes but without onions", { intent: "edit_cart", dish: "onion", change: "remove" }], ["haan par bina pyaz ke", { intent: "edit_cart", dish: "onion", change: "remove", language: "hinglish" }], ["no garlic in the dosa please", { intent: "edit_cart", dish: "garlic", change: "remove" }]])("%j is about how the dish is made", async (text, reads) => {
    const c = await withBill();
    const reply = await c.send(text, reads);
    expect(reply.text).not.toMatch(/not in your cart|cart mein nahi/);
    expect(reply.text).toMatch(/notes to the restaurant|Restaurant ko note/);
    expect(reply.data("preview")).toBeDefined();
    expect(await c.orders()).toEqual([]);
  });
  it.each(["the first one", "pehla wala"])("%j below a bill without cards means that bill", async (text) => {
    const c = await withBill();
    const reply = await c.send(text, { pick: 1 });
    expect(reply.data("preview")!.cart.items.map((i) => i.dish_id)).toEqual([DOSA]);
    expect(reply.data("options")).toBeUndefined();
  });
});
