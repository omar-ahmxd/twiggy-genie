import { createHash } from "node:crypto";
import { isKnownFood } from "../core/ingredients";
import type { ToolOutput } from "../contracts";
import { checkCart, type Verdict } from "./gate";
import { previewedAt, sameItems } from "./history";
import type { Preview, Raise } from "./messages";
import { phrases } from "./phrases";
import type { Request } from "./reading";
import { vary, type Desk } from "./turn";
import { ALLERGENS } from "../db/schema";
import { afterOrder, strictestDiet, type WishChange } from "./wishes";

/* The gate: the only way to a bill, and the only way to an order. The cart is checked before each of them. */

const UNSAFE = new Set(["allergen", "diet", "restaurant_closed"]);
const isBroken = ({ faults, overBy }: Verdict) => faults.length > 0 || overBy !== null;
export const isUnsafe = (result: ToolOutput<"add_to_cart">) => UNSAFE.has(result.reason ?? "");

/** Says what is wrong with the cart, if anything. */
export async function isCartWrong(d: Desk): Promise<boolean> {
  const verdict = await checkCart(d.basket, d.basket.wishes, d.user);
  if (isBroken(verdict)) explain(d, verdict);
  return isBroken(verdict);
}

/** "Should I leave out dairy?" It waits for an answer, and until then no bill holds such a dish. */
export const askToLeaveOut = (d: Desk, foods: string[], then: { request?: Request; then?: WishChange[] } = {}) => d.ask({ ...phrases.leaveOut(foods, d.language), leaveOut: foods, ...then });
/** Holds the bill back while the user has not said whether a food in it may harm somebody. */
function holdBack(d: Desk, { unsure }: Verdict): boolean {
  if (unsure.length === 0) return false;
  const [{ name, foods }] = unsure;
  d.say(phrases.mayHarm(name, foods, d.language));
  askToLeaveOut(d, foods);
  return true;
}

export async function showBill(d: Desk, { unsure = false } = {}): Promise<void> {
  const { basket, language, call } = d;
  // One reply asks for one thing. The bill comes back when that is settled.
  if (d.isAsking()) return d.say(phrases.billWaits(language));
  const verdict = await checkCart(basket, basket.wishes, d.user);
  if (isBroken(verdict)) return explain(d, verdict);
  if (holdBack(d, verdict)) return;
  const { total } = basket.wishes;
  // After a side question, the second confirmation of the same bill stays the second one.
  if (d.bill?.second && sameItems(d.bill.cart.items, basket.cart.items) && d.bill.delivery_address === d.user.address && Date.parse(d.bill.expires_at) > Date.now() + 30_000) {
    d.say(phrases.waitingAgain(d.bill.cart, language));
    return d.write({ type: "data-preview", data: d.bill });
  }
  const result = await call("preview_order", total !== null ? { max_total: Math.max(1, Math.floor(total)) } : {});
  if (!result.ok) return d.say(phrases.refused(result, "Your cart", total, language));
  d.say(unsure ? vary(d, phrases.sayExactly(language), phrases.sayExactlyAgain(language)) : phrases.waiting(language));
  d.write({
    type: "data-preview",
    data: {
      cart: result.cart!, delivery_address: result.delivery_address!, confirmation_id: result.confirmation_id!,
      expires_at: result.expires_at!, warnings: (result.warnings ?? []).map(phrases.warning), second: false,
      safety: {
        dishes: verdict.listed, diet: strictestDiet(d.user.diet, basket.wishes),
        left_out: [...ALLERGENS.filter((a) => d.user.allergens.includes(a) || basket.wishes.avoid.includes(a)), ...basket.wishes.foods.filter(isKnownFood)],
        ...(basket.wishes.foods.some((f) => !isKnownFood(f)) && { not_checked: basket.wishes.foods.filter((f) => !isKnownFood(f)) }),
      },
    },
  });
}

/** Only called when the last message is a plain yes to `shown`, and `shown` is in the reply directly before it. */
export async function place(d: Desk, shown: Preview): Promise<void> {
  const { basket, language, call } = d;
  const verdict = await checkCart(basket, basket.wishes, d.user);
  if (isBroken(verdict)) return explain(d, verdict, true);
  if (holdBack(d, verdict)) return;
  const id = shown.confirmation_id;
  // The same yes sent twice must not order twice, so its key comes from the bill it answers.
  const result = await call("place_order", { confirmation_id: id, idempotency_key: createHash("sha256").update(id).digest("hex") });
  if (result.ok && result.order) {
    d.say(phrases.placed(result.order.total, language));
    d.write({ type: "data-order", data: { ...result.order, restaurant_name: shown.cart.restaurant_name ?? result.order.restaurant_id } });
    d.write({ type: "data-cart", data: (await call("view_cart", {})).cart!, transient: true });
    basket.wishes = afterOrder(basket.wishes);
    d.request = null;
    d.save();
  } else if (result.reason === "reconfirm_required") {
    d.say(phrases.waitingAgain({ ...shown.cart, total: result.total ?? shown.cart.total }, language));
    d.write({ type: "data-preview", data: { ...shown, confirmation_id: result.confirmation_id!, expires_at: result.expires_at!, second: true } });
  } else if (UNSAFE.has(result.reason ?? "")) {
    explain(d, await checkCart(basket, basket.wishes, d.user), true);
  } else {
    d.write({ type: "data-cart", data: basket.cart, transient: true });
    // The cart panel can place an order too. Then this bill is done, not failed.
    const done = basket.cart.items.length === 0 && d.pastOrders.find((o) => o.status !== "CANCELLED" && Date.parse(o.placed_at) >= previewedAt(shown) && sameItems(o.items, shown.cart.items));
    if (done) return d.say(phrases.alreadyPlaced(done.restaurant_name, language));
    // Expired or changed: show what would really be ordered now, and ask again.
    d.say(phrases.notPlaced(language));
    d.bill = null;
    if (basket.cart.items.length > 0) await showBill(d);
  }
}

/** Says what is wrong with the cart and offers one way out. Nothing was ordered. */
function explain(d: Desk, { faults, overBy }: Verdict, wasYes = false): void {
  const { language } = d;
  if (faults.length > 0) {
    d.say(`${phrases.faults(faults, language)}${wasYes ? ` ${phrases.notOrderable(language)}` : ""}`);
    return d.ask({ ...phrases.removeFaults(faults.map((f) => f.name), language), remove: faults.map((f) => f.dish_id) });
  }
  if (!overBy) return d.say(phrases.notPlaced(language));
  d.say(phrases.cartOverLimit(overBy.total, overBy.limit, language));
  askToChange(d, { total: overBy.total }, { moreChips: [phrases.cheaperChip(language)] });
}

/** Each question is about one kind of thing: foods, the diet, or the limits. */
const oneByOne = ({ allow, anyDiet, ...limits }: WishChange): WishChange[] => [...(allow ? [{ allow }] : []), ...(anyDiet ? [{ anyDiet }] : []), ...(Object.keys(limits).length > 0 ? [limits] : [])];

/** The one question that can loosen a wish. `own`: the user brought it up. Otherwise Genie proposes it, and does so once per order. */
export function askToChange(d: Desk, changes: WishChange, { raise, request, then: after = [], moreChips = [], own = false }: { raise?: Raise; request?: Request; then?: WishChange[]; moreChips?: string[]; own?: boolean } = {}): void {
  const { language, messages, asked } = d;
  const [change, ...then] = [...oneByOne(changes), ...after];
  const isLimit = change.allow === undefined && change.anyDiet === undefined;
  const { text, chips } = phrases.change(change, d.basket.wishes, (isLimit && raise?.dish.name) || null, language);
  const earlier = messages.slice(messages.findLastIndex((m) => m.parts.some((p) => p.type === "data-order")) + 1)
    .flatMap((m) => m.parts.flatMap((p) => (p.type === "data-question" && p.data.change ? [p.data] : [])));
  if (!own && earlier.some((q) => q.text === text)) {
    return d.say(phrases.otherWays(change.total ?? change.each!, change.total === undefined, d.basket.cart.items.length > 0, language));
  }
  const dish = raise && { id: raise.dish.id, restaurant_id: raise.dish.restaurant_id, name: raise.dish.name, restaurant_name: raise.dish.restaurant_name };
  d.ask({
    text: asked?.text === text ? phrases.sameQuestion(text, language) : text, chips: [chips[0], ...moreChips, ...chips.slice(1)],
    change, ...(then.length > 0 && { then }), ...(request && { request }), ...(raise && { raise: { ...raise, dish: dish! } }),
  });
}
