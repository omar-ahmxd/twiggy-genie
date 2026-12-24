import { baseName } from "../core/finder";
import { interpret } from "../core/query";
import { agreesToCancel, isCancelCommand, isSame } from "./consent";
import { phrases } from "./phrases";
import type { Reading } from "./reading";
import type { Desk } from "./turn";

/* Orders that were placed already. Cancelling is always about a named order, and only a command or a yes does it. */

type Offered = { order_id: string; label: string };

export async function track(d: Desk) {
  const result = await d.call("track_order", {});
  if (!result.ok) return d.say(phrases.noOrder(d.language));
  const name = d.pastOrders.find((o) => o.id === result.order_id)?.restaurant_name;
  d.say(phrases.tracked(result.status!, name, result.next_status, d.language));
  const placed = d.pastOrders.find((o) => o.id === result.order_id)?.placed_at;
  if (placed && result.status !== "CANCELLED" && result.status !== "DELIVERED") d.say(phrases.arrives(new Date(Date.parse(placed) + result.eta_minutes! * 60_000).toISOString(), d.language));
}

const liveOrders = (d: Desk) => d.pastOrders.filter((o) => o.status !== "CANCELLED" && o.status !== "DELIVERED");
export const latestLive = (d: Desk) => { const [o] = liveOrders(d); return o ? phrases.orderLabel(o.items, o.restaurant_name) : null; };

/** The order that this answer picks: the only one with a yes, or one of several by its label. */
export const cancelChosen = (offered: Offered[], text: string) =>
  offered.length === 1 ? (agreesToCancel(text) ? offered[0] : undefined) : offered.find((o) => isSame(o.label, text));

const wordsIn = (text: string) => (text.toLowerCase().match(/[a-z]{3,}/g) ?? []).map((w) => w.replace(/s$/, ""));
/** The words that can name a dish. The search knows the Hindi ones. */
const namesIn = (text: string) => [...wordsIn(text), ...interpret({ query: text }).dishWords];
/** The live orders that the message names, by dish or restaurant: "the noodles one" is the order of Veg Hakka Noodles. */
function named(d: Desk, reading: Reading) {
  const foods = reading.statements.filter((s) => s.kind === "food" && s.direction !== "states").map((s) => s.value.trim());
  const wanted = [...reading.items.map((i) => i.dish), reading.restaurant, ...foods].filter((n) => n);
  const text = d.text.toLowerCase(), said = namesIn(text);
  const live = liveOrders(d);
  const byWord = live.filter((o) => o.items.some((i) => wordsIn(baseName(i.name)).some((w) => w !== "veg" && said.includes(w))));
  if (byWord.length > 0) {
    const whole = byWord.filter((o) => o.items.some((i) => text.includes(baseName(i.name).toLowerCase())));
    return whole.length > 0 ? whole : byWord;
  }
  const label = (o: (typeof live)[number]) => wordsIn(phrases.orderLabel(o.items, o.restaurant_name));
  return live.filter((o) => wanted.some((n) => { const all = wordsIn(n!); return all.length > 0 && all.every((w) => label(o).includes(w)); }));
}
/** "Cancel my order", and nothing else, is about an order that was placed, if there is one. */
export const cancelsPlaced = (d: Desk) => isCancelCommand(d.text) && liveOrders(d).length > 0;
/** "Cancel it" is about the bill, the cards or the question on the screen, unless it names an order that was placed. */
export const meansPlacedOrder = (d: Desk, reading: Reading) => (!d.bill && !d.offer && (!d.asked || isCancelCommand(d.text))) || named(d, reading).length > 0;

/** "What if I cancel?" is answered with the order's name and a question, however the model reads it. "Don't cancel it" is not. */
const FORBIDS = /\b(not|never|without|mat|nahi|nahin)\b|\b(do|wo|did|would)n['’]?t\b|मत|नहीं/i;
/** "I don't want the dosa, cancel it": the first part turns down the food, not the cancelling. */
const TURNS_DOWN = /(\bnah(i|in) chahiye|नहीं चाहिए|\b(do not|don['’]?t) (want|need)(?! (you |me )?to\b))(?=.*(cancel|कैंसल))/gi;
const forbids = (text: string) => FORBIDS.test(text.replace(TURNS_DOWN, " "));
export const asksToCancel = (text: string) => /cancel|कैंसल/i.test(text) && !forbids(text);
export const forbidsCancelling = (text: string) => /cancel|कैंसल/i.test(text) && forbids(text);
/** "Cancel the dosa order" is about an order, unless the dosa is in the cart. */
export const cancelsNamed = (d: Desk, reading: Reading) => asksToCancel(d.text) && named(d, reading).length > 0
  && !d.basket.cart.items.some((i) => wordsIn(baseName(i.name)).some((w) => w !== "veg" && namesIn(d.text).includes(w)));

export async function cancel(d: Desk, reading: Reading) {
  const { language } = d;
  const all = liveOrders(d);
  const label = (o: (typeof all)[number]) => phrases.orderLabel(o.items, o.restaurant_name);
  if (all.length === 0) return d.say(phrases.noLiveOrder(language));
  const matching = named(d, reading);
  const names = reading.items.some((i) => i.dish) || reading.restaurant !== null;
  if (names && matching.length === 0) d.say(phrases.noSuchOrder(all.map(label), language));
  const choices = matching.length > 0 ? matching : all;
  const offered = choices.map((o) => ({ order_id: o.id, label: label(o) }));
  if (choices.length > 1) return askWhich(d, offered);
  if (choices[0].status === "OUT_FOR_DELIVERY") return d.say(phrases.tooLate(offered[0].label, language));
  if (isCancelCommand(d.text) && all.length === 1 && d.basket.cart.items.length === 0 && !d.bill && !d.offer && !d.asked) return cancelOrder(d, offered[0]);
  if (!names || matching.length > 0) d.say(phrases.canCancel(offered[0].label, language));
  d.ask({ ...phrases.askToCancel(language), cancel: offered });
}
export const askWhich = (d: Desk, offered: Offered[]) => d.ask({ ...phrases.askWhichToCancel(offered.map((o) => o.label), d.language), cancel: offered });

export async function cancelOrder(d: Desk, { order_id, label }: Offered) {
  const result = await d.call("cancel_order", { order_id });
  d.say(result.ok ? phrases.cancelled(label, d.language) : result.reason === "too_late_to_cancel" ? phrases.tooLate(label, d.language) : phrases.noLiveOrder(d.language));
}
