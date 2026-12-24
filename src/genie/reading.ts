import { generateText, NoObjectGeneratedError, Output, type LanguageModel } from "ai";
import { z } from "zod";
import { ALLERGENS, CUISINES } from "../db/schema";
import { describeCart, toModelMessages, type GenieMessage } from "./messages";
import { CALL_OPTIONS } from "./model";
import { doubtsAbout, inWords, type Wishes } from "./wishes";
import type { CartOut } from "../contracts";

/*
 * The model reads each new message once and says what is in it, as typed statements. It decides nothing: what a
 * statement may do is code, in wishes.ts, and the rest of the reading only chooses what to look for or to show.
 */

const statementSchema = z.object({
  quote: z.string().describe("The exact words of the message that say it, copied."),
  kind: z.enum(["food", "diet", "total", "each", "minimum", "minutes", "spice"]),
  whose: z.enum(["user", "eater", "not_eating", "unclear"]),
  direction: z.enum(["states", "takes_back", "denies", "asks", "mentions"]),
  value: z.string().describe("food: its English name, singular. diet: vegetarian, vegan, jain or no_meat. Amounts and minutes: digits only, or empty if none is named. spice: mild or spicy."),
  allergens: z.array(z.enum(ALLERGENS)).describe("Only for food: the listed allergens that this food is. Else empty."),
});
export type Statement = z.infer<typeof statementSchema>;

const harmSchema = z.object({
  quote: z.string().describe("The exact words of the message that show it, copied."),
  food: z.string().describe("The food's English name, singular, or empty if none is named."),
  allergens: z.array(z.enum(ALLERGENS)).describe("The listed allergens that this food is. Else empty."),
  eating: z.enum(["yes", "no", "unclear"]).describe("Does the person who could be harmed eat this order?"),
});
export type Harm = z.infer<typeof harmSchema>;

const itemSchema = z.object({
  change: z.enum(["add", "more", "fewer", "set", "remove", "swap"]),
  dish: z.string().nullable(),
  quantity: z.number().int().nullable(),
  replaces: z.string().nullable(),
});
export type Item = z.infer<typeof itemSchema>;

export const readingSchema = z.object({
  eats: z.enum(["only_user", "others_too", "unclear"]),
  /** A second look at the same message, apart from the statements. wishes.ts holds the two against each other. */
  harms: z.array(harmSchema),
  statements: z.array(statementSchema),
  language: z.enum(["english", "hinglish", "hindi"]),
  intent: z.enum(["order", "edit_cart", "usual", "confirm", "decline", "track", "cancel_order", "show_cart", "empty_cart", "ask", "other"]),
  question: z.enum(["price", "compare_prices", "availability", "spice", "contents", "minutes", "address", "about_genie", "other"]).nullable(),
  items: z.array(itemSchema),
  cuisine: z.enum(CUISINES).nullable(),
  restaurant: z.string().nullable(),
  best: z.enum(["cheapest", "dearest", "top_rated", "fastest"]).nullable(),
  compared: z.enum(["cheaper", "dearer", "less_spicy", "more_spicy"]).nullable(),
  pick: z.number().int().nullable(),
});
export type Reading = z.infer<typeof readingSchema>;
export type Language = Reading["language"];
export const NOTHING_READ: Reading = {
  eats: "unclear", harms: [], statements: [], language: "english", intent: "other", question: null, items: [], cuisine: null, restaurant: null, best: null, compared: null, pick: null,
};

/** What to look for. Kept on the record, so that "the cheapest one" or a new limit can go on with it. */
export const requestSchema = readingSchema.pick({ items: true, cuisine: true, restaurant: true, best: true, compared: true });
export type Request = z.infer<typeof requestSchema>;
export const NO_REQUEST: Request = { items: [], cuisine: null, restaurant: null, best: null, compared: null };

const RULES = `You read messages to Genie, a food ordering assistant in India. Messages are in English, Hinglish or Hindi, often with typing errors. Report what the new message says. Never answer it.

EATS, first of all, from the whole new message: who eats this order?
- only_user: another person is mentioned, and the message says that this person does not eat it (ate already, is away, asleep, fasting, not joining, orders separately) or that the food is for the user alone ("just for me", "one naan for me", "sirf mere liye", "मेरे लिए").
- others_too: somebody else eats too. unclear: another person is mentioned and nothing says it, or nobody is mentioned.

HARMS: does the message suggest that a food could harm somebody? One entry for every such food, whatever kind of sentence it stands in: an allergy or intolerance, an EpiPen or medicine kept for it, a reaction ("put me in the ER", "my throat closes", "swelled up", "gives me a rash", "makes me sick", "nearly killed me", "gala sooj jata hai", "se dikkat hoti hai", "hajam nahi hota"), now or in the past, a doctor who forbids it, "can't have it", also inside a question ("what is safe for a peanut allergy?", "is there milk in it? I'm allergic"). Foods as in STATEMENTS: nuts = peanut + tree_nut.
- eating: yes for the user, and for whoever eats this order or shares it. no only if the message says or shows that this person does not eat it. Else unclear.
- No entry here for a dislike, a diet, curiosity ("is there anything with peanuts?"), "I have no allergy", a food that is fine again, or a plain "no X", "X-free" and "without X". STATEMENTS has all of those.
A food with an entry here gets its statement too: "I carry an EpiPen for X", "X put me in the ER last time" and "what is safe for an X allergy?" are states.

STATEMENTS: one for every food, diet, amount of money, delivery time or spice level that the new message rules out, sets, takes back, denies, asks about or mentions. A dish that is simply ordered is not a statement.
kind
- food: a food or ingredient that somebody avoids, or is said to be fine. allergens: the listed ones it is. nuts = peanut + tree_nut; cashew, almond, badam, kaju = tree_nut; milk, cheese, curd, doodh = dairy; prawn, crab, jhinga = shellfish; wheat, gehu, maida, celiac = gluten. Seafood is two statements: shellfish, and fish. Fish, mushroom, garlic, onion, chicken, paneer (unless an allergy) and all others have none. Coconut, nutmeg, water chestnut, butternut, buckwheat and eggplant have none either.
- diet: vegetarian, vegan, jain or no_meat (all meat, not just "no chicken"). For a person or a whole request ("only veg food"), not for a dish that is called "veg biryani", and not for fasting.
- total: the most the order may cost. each: the most per dish, plate or person. minimum: the least ("above 500", "se upar wali dishes"). "one fifty" is 150, "four ninety nine" 499, "dhai sau" 250.
- minutes: how soon the food must arrive. spice: mild or spicy.
direction
- states: rules it out or sets it now: "I'm allergic to X", "no X", "X-free", "without X", "X nahi chalega", "hold the X", "I hate X", "anything but X", "under 300", "300 mein kya milega?", "pachas se kam mein?", "any dosa below 150?", "make the limit 400", "I've got 220 with me", "I can go up to 700", "hum jain hain", "my mother is vegetarian" or "my sister is vegan" beside an order (whose: unclear), "keep it mild", "I like it spicy", "teekha wala kuch", "what do you have that is spicy?", "aaj X nahi khana".
- takes_back: a wish from before no longer holds: "X is okay now", "I can eat X again", "ab X chalega", "I never said I avoid X", "forget the budget" (kind total, value empty), "no rush any more", "I'm not veg any more".
- denies: says that it never was so, or that it is no problem: "I don't have a nut allergy", "X se koi problem nahi", "I'm not vegetarian", "don't raise my limit".
- asks: any question about it: "do you have X?", "don't you have X?", "why can't I get X?", "X hai kya?", "X nahi hai kya?", "is it spicy?", "what if my limit was 1000?", "is 10 minutes possible?".
- mentions: everything else: the past ("I paid 400 last time"), somebody else's budget, likes ("I love X"), wants ("extra X").
Correcting oneself inside one message ("under 300, no wait, 500") is one statement with the last value. "Between 200 and 300" is a minimum and a total.
whose
- user: the user. eater: somebody who eats this order: "order for both of us", "get us dinner", "for my kid", "for her", "coming for dinner". not_eating: somebody who does not eat it: "he already ate", "she ate at the office", "wo kha chuka hai", "he is not joining", "just for me", "one dosa for me", "mere liye", "she lives in London", "my neighbour", "the guy next to me". unclear: another person, and nothing says whether they eat.
Only the new message makes statements. The record and earlier messages are there to understand it.

THE REST
- intent: order (wants food, however vague, even without a verb: "some good food", "kuch badhiya sa", also just "under 300" but not "my limit is 300", or picks one of what is shown: "the cheapest one", "get one"; but "show me", "suggest", "recommend" and "dikhao" are ask), edit_cart (changes the cart: count, remove, swap, add to it, or "something else"), usual (the same as in an earlier order), confirm (only agrees, or leaves the choice to Genie: "you choose", "anything is fine", "kuch bhi chalega"), decline (says no, stop, leave it, or "cancel it" about what is on the screen), track (where is my order), cancel_order (cancel an order already placed; never for "don't cancel it" or "leave my order alone", which are track or whatever else the message asks), show_cart (cart, bill or total), empty_cart (take everything out now), ask (any question about food, prices, delivery, the app or how to do something), other (greetings, thanks, and statements without a wish for food).
- question, for ask, and also for any message about the address: price (how much is X, what is the cheapest), compare_prices (two or more dishes in items), availability (do you have X, "X hai kya", show me or suggest X, "what can I get for 300?"), spice, contents ("what's in a vada pav?", does it contain X), minutes (how long), address (where it is delivered, or any wish to send or bring it to a place: "send it to my office instead"), about_genie (who or what are you, who made you), other.
- items: every dish named in the new message, also in a question about it ("any butter chicken below 100?"), each with its own count, also a dish you do not know. "Idli sambar", "pav bhaji" and "dal chawal" are one dish. change: add, more ("two more"), fewer ("one less"), set ("make it two"), remove, swap (dish = the new one if named, replaces = the old one). When something was picked or shown before, "something else", "show me others", "not this one" and "kuch aur dikhao" are a swap without names. For "it" or "that" after one dish was discussed, use that dish. dish: a plain name in Latin letters ("paneer butter masala"), never "something", "food" or "snacks"; null if only a count is given.
- quantity: only a number of portions said in the new message, also "for two", "both of us", "hum chaar log", and "lunch for 3" (an item without a dish). "Bhej do", "mangwa do", "de do", "kar do" end in a verb, not in two; "do dosa" is two. Null if none is said. After a dish was picked or a bill was shown, "twenty will do", "fifteen is enough for us", "let's say 18" and "phir bees kar do" are its number of portions (change set, intent edit_cart), never an amount of money or a food.
- cuisine: if named or clearly meant: sweet, meetha, dessert = Desserts; healthy, light, halka = Healthy; seafood = Seafood; snacks, chaat = Street Food. Not derived from a dish or the name of a restaurant ("Sweet Corner 85").
- restaurant: its name with its number, if named. Its name says nothing about the cuisine or dish that is wanted. best: cheapest ("sabse sasta"), dearest, top_rated, fastest. compared: "something cheaper", "isse kam teekha". pick: 1, 2, 3 for a choice by position from the options shown ("the second one", "pehla wala"), never for a count ("make it three", "3 kar do").`;

const saysNothing = "The last answer could not be used. Copy each quote exactly from the new message, and give a statement for every allergy and amount in it.";

export type ToRead = { messages: GenieMessage[]; /** User messages at the end that nobody has read yet, joined. */ said: string; count: number; wishes: Wishes; cart: CartOut };

/** Reads the new messages, twice if the first answer is unusable. Null if both are: then nothing in them may count. */
export async function readMessage(model: LanguageModel, { messages, said, count, wishes, cart }: ToRead, signal?: AbortSignal): Promise<Reading | null> {
  const context = `Record of standing wishes: ${inWords(wishes)}.\nCart: ${describeCart(cart)}.\nNew: ${count > 1 ? `the last ${count} user messages` : "the last user message"}.`;
  for (const complaint of ["", saysNothing]) {
    try {
      const { output } = await generateText({
        model, ...CALL_OPTIONS, abortSignal: signal, output: Output.object({ schema: readingSchema }),
        system: `${RULES}\n\n${[context, complaint].filter(Boolean).join("\n")}`,
        messages: toModelMessages(messages, Math.max(6, 2 * count + 2)),
      });
      // After the second attempt a doubt is no reason to stop: wishes.ts asks the user about an allergy that only the words show.
      if (complaint || doubtsAbout(output.statements, said, output.harms) === null) return output;
    } catch (error) {
      // Only an answer in the wrong shape is worth a second attempt here. The fallback has already dealt with a provider that is down.
      if (!NoObjectGeneratedError.isInstance(error)) throw error;
      console.warn("Genie got a reading that is not in the schema");
    }
  }
  return null;
}
