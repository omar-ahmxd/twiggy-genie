import { MAX_QUANTITY } from "../config";
import { baseName } from "../core/finder";
import { openBasket } from "./basket";
import { askToChange, askToLeaveOut, isCartWrong, place, showBill } from "./bill";
import { answerFact } from "./facts";
import { answerFreely } from "./answer";
import { agreesToAllow, agreesToEmpty, agreesToLeaveOut, agreesToRaise, agreesToRemove, isEmptyCommand, isPlainNo, isPlainYes, isShowCommand, onlyLimit } from "./consent";
import { correct } from "./correct";
import { billBehind, billToConfirm, remember, sameItems, sealed } from "./history";
import { cardBefore, fromLastReply, textOf, type Option } from "./messages";
import { askWhich, asksToCancel, cancel, cancelChosen, cancelOrder, cancelsNamed, cancelsPlaced, forbidsCancelling, latestLive, meansPlacedOrder, track } from "./orders";
import { isBillQuestion, phrases } from "./phrases";
import { NO_REQUEST, NOTHING_READ, readMessage, type Language, type Reading, type Request } from "./reading";
import { addUsual, cardPressed, chosenCard, nameHas, put, remove, shop, takeRaised } from "./shop";
import { askWhatToEat, vary, type Desk, type Turn } from "./turn";
import { allowedBy, changed, heed, judge, NO_WISHES, settled, tightened, type WishChange, type Wishes } from "./wishes";

export type { Turn } from "./turn";

/**
 * One turn of Genie. The model reads what the message says, and answers open questions. Everything that counts is code:
 * what the last message agrees to, what the record of wishes becomes, what goes into the cart, the bill and the order.
 */
export async function runTurn(turn: Turn): Promise<void> {
  const { user, messages, call, now = new Date() } = turn;
  let isAsking = false;
  const write: Turn["write"] = (part) => { isAsking ||= part.type === "data-question" || part.type === "data-options"; turn.write(part); };
  const current = messages.length - 1;
  const text = textOf(messages[current]);
  void turn.weather?.(user.city).catch(() => null); // starts early, and only a question about what to eat waits for it

  let textId = 0;
  const say = (sentence: string) => {
    if (!sentence) return;
    isAsking ||= /\?\s*$/.test(sentence) && !isBillQuestion(sentence);
    const id = `say-${textId++}`;
    write({ type: "text-start", id });
    write({ type: "text-delta", id, delta: sentence });
    write({ type: "text-end", id });
  };
  const basket = await openBasket(call, (cart) => write({ type: "data-cart", data: cart, transient: true }));
  const recalled = remember(messages, turn.pastOrders, turn.secret);
  const { memory } = recalled;
  const [waiting, reread] = [recalled.waiting, recalled.reread].map((list) => list.filter((m) => !isRoutine(textOf(m))));

  const bill = billToConfirm(messages, current);
  const behind = bill ?? billBehind(messages, current);
  const asked = cardBefore(messages, current, "question");
  const d: Desk = {
    ...turn, write, isAsking: () => isAsking, now, basket, text, language: guessLanguage(text) ?? memory?.language ?? "english", asked, say,
    bill: behind && basket.cart.items.length > 0 && (bill || sameItems(behind.cart.items, basket.cart.items)) ? behind : null, offer: fromLastReply(messages, "options"), request: memory?.request ?? null,
    ask: (question) => write({ type: "data-question", data: question }),
    save: () => write({ type: "data-wishes", id: "wishes", data: sealed({ ...basket.wishes, language: d.language, request: d.request, at: new Date().toISOString() }, text, turn.secret) }),
  };
  const remembered = (wishes: Wishes) => { basket.wishes = wishes; d.save(); };

  /* ---------- 1. what the message answers, by code alone. Only a card directly before it can be answered. ---------- */

  const onBill = bill?.cart.items.length === 1 ? bill.cart.items[0].name : "";
  const agreed = asked?.change ? agreedChange(text, asked.change) : null;
  const pressed = cardPressed(d.offer, text);
  // "Yes" right after "I did not add X, say 'Y is okay'" neither allows Y nor means any other dish.
  const previous = messages[current - 1];
  const refused = !bill && !asked && !d.offer && basket.cart.items.length === 0 && previous?.role === "assistant" && isPlainYes(text) ? phrases.refusedIn(textOf(previous)) : null;
  const answer = bill && isPlainYes(text, onBill) ? "place" as const
    : agreed ? "change" as const
    : asked?.leaveOut && agreesToLeaveOut(text) ? "leave out" as const
    : asked?.remove && agreesToRemove(text) ? "remove" as const
    : asked?.emptyCart && agreesToEmpty(text) ? "empty" as const
    : asked?.cancel && cancelChosen(asked.cancel, text) ? "cancel" as const
    : asked?.cancel && isPlainYes(text) ? "which" as const
    : (bill || asked || d.bill) && isPlainNo(text) ? "no" as const
    : isShowCommand(text) ? "show" as const
    : isEmptyCommand(text) ? "empty" as const
    : pressed ? "card" as const
    : refused ? "refused" as const : null;

  /* ---------- 2. the record: the model reads, code decides what that may do ---------- */

  // Messages that no record covers come first. While one of them cannot be read, nobody knows what it ruled out, so there is no bill.
  let before = recalled.wishes;
  if (reread.length > 0) {
    const earlier = reread.map(textOf).join("\n");
    const read = await readMessage(turn.model, { messages: reread, said: earlier, count: reread.length, wishes: NO_WISHES, cart: basket.cart }, turn.signal);
    if (!read) return say(phrases.notReadEarlier(shortened(textOf(reread[0])), d.language));
    const { statements, harms, items } = correct(read, earlier, earlier, NO_WISHES);
    const { extra, ask } = heed(harms, statements, earlier, NO_WISHES, items.map((i) => i.dish));
    const { wishes: older } = judge([...statements, ...extra], earlier, NO_WISHES, ask);
    const lower = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.min(a, b));
    before = { ...tightened(before, older), total: lower(before.total, older.total), each: lower(before.each, older.each) };
  }
  const said = [...waiting.map(textOf), ...(answer === null ? [text] : [])].join("\n");
  const answered = said ? await readMessage(turn.model, { messages, said, count: waiting.length + 1, wishes: before, cart: basket.cart }, turn.signal) : NOTHING_READ;
  if (!answered) {
    // Nothing is known about this message. The record stays, nothing is ordered, and the user is told to say it again.
    // Without a new copy of the record the message stays unread, so every later turn reads it first.
    return say(vary(d, phrases.notRead(d.language), phrases.notReadAgain(d.language)));
  }
  const reading = correct(answered, said, text, before);
  if (answer === null) d.language = reading.language;
  const { intent } = reading;
  const { extra, ask: doubtful, nameless } = heed(reading.harms, reading.statements, said, before, reading.items.map((i) => i.dish));
  const { wishes: read, change, added, states } = judge([...reading.statements, ...extra], said, before, doubtful);
  // "Raise my limit to 900" and nothing else is a command. Any other wish to loosen something gets one question.
  const command = answer === null ? limitCommand(text, before) ?? limitSentence(reading, text, before) : null;
  const applied = agreed ?? command;
  let wishes = applied ? changed(read, applied) : read;
  // "No, peanuts are fine" answers the question too. Anything less clear leaves it open.
  const isFine = asked?.leaveOut && (answer === "no" || (isPlainNo(text.split(/[,.!।]/)[0]) && reading.statements.some((s) => s.kind === "food" && (s.direction === "takes_back" || s.direction === "denies"))));
  if (asked?.leaveOut && (answer === "leave out" || isFine)) wishes = settled(wishes, asked.leaveOut, answer === "leave out");
  if (basket.cart.max_total !== null && applied?.total === undefined) wishes = { ...wishes, total: Math.min(wishes.total ?? Infinity, basket.cart.max_total) };
  remembered(wishes);
  const unlisted = { uncheckable: added.foods.filter((f) => wishes.foods.includes(f)), isFirst: before.foods.length === 0 };
  const fresh: Request = { items: reading.items, cuisine: reading.cuisine, restaurant: reading.restaurant, best: reading.best, compared: reading.compared };
  const stated = new Set(reading.statements.filter((s) => s.direction === "states").map((s) => s.kind as string));
  const isEmpty = basket.cart.items.length === 0;

  /* ---------- 3. answers ---------- */

  if (answer !== null && added.foods.length + Number(added.diet !== null) > 0) say(phrases.noted({ ...added, limit: false }, wishes, unlisted, d.language));
  if (answer === "place") return place(d, bill!);
  if (answer === "refused") return say(phrases.yesToRefusal(refused!.dish, refused!.food, d.language));
  if (asked?.leaveOut && (answer === "leave out" || isFine)) {
    say(answer === "leave out" ? phrases.noted({ foods: asked.leaveOut, diet: null, guess: false, limit: false, careful: false }, wishes, unlisted, d.language) : phrases.notLeftOut(asked.leaveOut, d.language));
    if (asked.then?.length) return askToChange(d, asked.then[0], { own: true, then: asked.then.slice(1), request: asked.request });
    if (!isEmpty && await isCartWrong(d)) return;
    if (asked.request) return shopFor(asked.request, false, new Set());
    return isEmpty ? askWhatToEat(d, "what_to_eat") : showBill(d);
  }
  if (answer === "remove") return remove(d, asked!.remove!);
  if (answer === "empty") return empty();
  if (answer === "cancel") return cancelOrder(d, cancelChosen(asked!.cancel!, text)!);
  if (answer === "which") return askWhich(d, asked!.cancel!);
  if (answer === "no" && asked?.then?.length) {
    say(phrases.keptAsIs(d.language));
    return askToChange(d, asked.then[0], { own: true, then: asked.then.slice(1), request: asked.request, raise: asked.raise });
  }
  if (answer === "no" && !bill && d.bill) { say(phrases.keptAsIs(d.language)); return showBill(d); }
  if (answer === "no") return say(asked?.change || asked?.remove || asked?.cancel || asked?.emptyCart ? phrases.kept(d.language) : phrases.declined(isEmpty, null, d.language));
  if (answer === "show") return showOrder();
  if (answer === "card") return choose(pressed!, null, d.offer!.replaces);

  if (applied) {
    // The server keeps a limit locked while the cart has dishes. The user has just agreed to change it.
    const locked = basket.cart.max_total;
    if (applied.total !== undefined && locked !== null && (wishes.total === null || wishes.total > locked)) {
      const lost = await basket.rebuild();
      if (lost.length > 0) say(phrases.lost(lost, d.language));
    }
    const raise = asked?.raise;
    if (raise && (raise.each ? (wishes.each ?? Infinity) >= raise.amount : (wishes.total ?? Infinity) >= raise.amount)) return takeRaised(d, raise);
    say(phrases.changedWish(applied, before, d.language));
    if (agreed && asked?.then?.length) return askToChange(d, asked.then[0], { own: true, then: asked.then.slice(1), request: asked.request, raise: asked.raise });
    const goOn = isSearch(fresh) ? fresh : asked?.request ?? (isEmpty ? d.request : null);
    if (goOn && (isEmpty || isSearch(goOn) || goOn.items.length > 0)) return shopFor(goOn, false, new Set(["total"]));
    return isEmpty ? askWhatToEat(d, "what_to_eat") : showBill(d);
  }

  /* ---------- 4. wishes ---------- */

  const looksForFood = ["order", "edit_cart", "usual", "ask", "confirm"].includes(reading.intent);
  say(phrases.noted({ ...added, limit: added.limit && !looksForFood }, wishes, unlisted, d.language));
  // A food that may harm somebody is settled first. The rest of the message goes on after the answer.
  const newDoubts = wishes.unsure.filter((f) => !before.unsure.includes(f));
  if (newDoubts.length > 0) return askToLeaveOut(d, newDoubts, { ...((isSearch(fresh) || intent === "order") && { request: fresh }), ...(change && { then: [change] }) });
  if (nameless) return d.ask(phrases.whichFood(d.language));
  if (change) {
    // It goes on after a yes: with this message if it asks for something, or else with what was asked for before.
    const isNew = isSearch(fresh) || (!isEmpty && fresh.items.length > 0) || (intent === "order" && (stated.has("diet") || stated.has("spice") || stated.has("minutes")));
    if (isNew) return askToChange(d, change, { own: true, request: fresh });
    const count = fresh.items[0]?.quantity ?? null, last = asked?.request ?? (isEmpty ? d.request : null);
    const request = last && count !== null ? { ...last, items: last.items.map((i) => ({ ...i, quantity: count })) } : last;
    return askToChange(d, change, { own: true, ...(request && { request }), ...(asked?.raise && count === null && { raise: asked.raise }) });
  }
  // A new wish can make the cart wrong. That comes before anything else, unless the user is already changing it.
  if (states && !isEmpty && fresh.items.length === 0 && !fresh.compared && await isCartWrong(d)) return;

  /* ---------- 5. what the user wants ---------- */

  // "The first one after all" can also mean cards from a little earlier.
  if (reading.pick !== null && !d.offer) d.offer = messages.slice(-7, -1).flatMap((m) => m.parts.flatMap((p) => (m.role === "assistant" && p.type === "data-options" ? [p.data] : []))).at(-1) ?? null;
  const chosen = chosenCard(d.offer, reading, text, d.request?.best != null);
  // "The first one" is a place in the list, and models read a count of one into it.
  const count = reading.items[0]?.quantity ?? null;
  // "The first one" below a bill without any cards can only be that bill.
  if (reading.pick !== null && !d.offer && d.bill && !fresh.items.some((i) => i.dish)) return showBill(d, { unsure: true });
  if (chosen) return choose(chosen, count === 1 && reading.pick !== null ? null : count, intent === "edit_cart" && reading.items[0]?.change === "add" ? undefined : d.offer!.replaces);

  // "Empty my cart and order a dosa": the first part is a plain command.
  if (!isEmpty && fresh.items.length > 0 && isEmptyCommand(text.split(/\band\b|\baur\b|[,.]/i)[0])) {
    await empty();
    return shopFor(fresh);
  }
  if (reading.question === "address") {
    await answerFact(d, reading, stated);
    // "Send two dosas to my office" is an order all the same.
    if (intent !== "order" || !fresh.items.some((i) => i.dish)) return d.bill ? showBill(d) : undefined;
  }
  // "Show me others" and "no, something else", however they are read, are about the dish or the cards on the screen.
  const wantsOther = fresh.items.some((i) => i.change === "swap" && !i.dish && !i.replaces) && (d.offer !== null || !isEmpty);
  if (wantsOther && (intent === "ask" || intent === "decline")) return order();
  if (cancelsPlaced(d)) return cancel(d, reading);
  if (intent !== "cancel_order" && cancelsNamed(d, reading)) return cancel(d, reading);
  switch (intent) {
    case "cancel_order":
      if (forbidsCancelling(text)) { await track(d); return d.bill ? showBill(d) : undefined; }
      return meansPlacedOrder(d, reading) ? cancel(d, reading) : say(phrases.declined(isEmpty, latestLive(d), d.language));
    case "decline": return say(phrases.declined(isEmpty, null, d.language));
    case "track":
      if (asksToCancel(text)) return cancel(d, reading);
      await track(d);
      return d.bill ? showBill(d) : undefined;
    // "One medu vada, please. Show me the bill." is read as "show my cart" by the model at times. A dish to add that is not in
    // the cart yet is an order all the same; the bill comes after it.
    case "show_cart": if (fresh.items.some((i) => i.change === "add" && i.dish && !basket.cart.items.some((l) => nameHas(l.name, i.dish!)))) return order();
      return showOrder();
    case "empty_cart": if (fresh.items.some((i) => i.dish)) return order();
      return isEmpty ? say(phrases.alreadyEmpty(d.language)) : d.ask({ ...phrases.askToEmpty(d.language), emptyCart: true });
    case "usual": {
      const usual = await turn.usualOrders();
      if (usual.length === 0) return askWhatToEat(d, "no_past_order");
      return isEmpty ? addUsual(d, usual, reading.items[0]?.quantity ?? null) : showBill(d);
    }
    case "ask": case "other": {
      if (asksToCancel(text) && latestLive(d) && isEmpty) return cancel(d, reading);
      if (intent === "other" && states) {
        // "Under 300" is an answer to "what would you like?", and "I'm allergic to nuts" is not.
        if (isEmpty && justAsked() && ["total", "each", "minimum", "minutes", "spice"].some((kind) => stated.has(kind))) return order();
        return isEmpty ? askWhatToEat(d, "what_to_eat") : showBill(d);
      }
      try {
        if (!(await answerFact(d, reading, stated))) await answerFreely(d);
      } catch (error) {
        if (!d.bill || turn.signal?.aborted) throw error;
        say(phrases.cannotTell(d.language)); // the bill is still worth showing
      }
      // The bill comes again below the answer, so that the next yes is a yes to it.
      if (isSearch(fresh) || stated.size > 0) d.request = fresh;
      d.save();
      return d.bill ? showBill(d) : undefined;
    }
    case "confirm":
      if (!isEmpty) return showBill(d, { unsure: bill !== null });
      return turn.pastOrders.length > 0 && !justAsked() ? track(d) : order();
    default: return order();
  }

  /* ---------- steps ---------- */

  function justAsked() { return asked !== null && !asked.leaveOut && !asked.change && !asked.remove && !asked.emptyCart && !asked.cancel; }

  async function order(): Promise<void> {
    const { items } = fresh;
    // "Just order the paneer" with the paneer in the cart is no second portion.
    const isThere = (i: Request["items"][number]) => i.change === "add" && i.dish !== null && basket.cart.items.some((l) => nameHas(l.name, i.dish!) && (i.quantity === null || (intent === "order" && i.quantity === l.quantity)));
    if ((intent === "order" || intent === "edit_cart") && items.length > 0 && items.every(isThere)) return showBill(d, { unsure: bill !== null });
    const count = items.find((i) => i.dish === null && i.quantity !== null)?.quantity ?? null;
    // A taste, price, time, cuisine or restaurant is enough to go on, so Genie picks a dish and shows the bill.
    if (isSearch(fresh) || stated.size > 0) return shopFor(fresh);
    // "Make it three" under cards is a count for one of them.
    if (isEmpty && d.offer && count !== null && !items.some((i) => i.change === "fewer" || i.change === "remove")) {
      if (d.offer.dishes.length === 1) return choose(d.offer.dishes[0], count);
      say(phrases.whichOne(Math.min(count, MAX_QUANTITY), d.language));
      return write({ type: "data-options", data: { ...d.offer, quantity: Math.min(Math.max(count, 1), MAX_QUANTITY) } });
    }
    if (!isEmpty && items.length > 0) return shop(d, fresh);
    if (!isEmpty && intent === "edit_cart") return showBill(d);
    // Nothing to go on: one question, and the second time Genie picks something.
    if (justAsked()) return shopFor({ ...fresh, items: count !== null ? [{ change: "add", dish: null, quantity: count, replaces: null }] : [] }, true);
    return askWhatToEat(d, intent === "edit_cart" ? "what_to_change" : "what_to_eat", count);
  }

  function shopFor(request: Request, useDefault = false, about = stated): Promise<void> {
    const previous = d.request;
    if (request.items.some((i) => i.dish) || request.cuisine || !previous) { d.request = request; d.save(); }
    return shop(d, request, { act: !applied, useDefault, stated: about, previous });
  }

  async function choose(dish: Option, quantity: number | null, replaces?: string) {
    // Cards can be older than an allergy or a diet.
    if (!allowedBy(basket.wishes, dish)) return shop(d, { ...NO_REQUEST, items: [{ change: "add", dish: baseName(dish.name), quantity, replaces: null }] }, { act: true, useDefault: false, stated: new Set(), previous: d.request });
    if (!(await put(d, dish, quantity ?? d.offer!.quantity ?? null, replaces))) await showBill(d);
  }

  async function showOrder() {
    if (basket.cart.items.length > 0) return showBill(d);
    return turn.pastOrders.length > 0 ? track(d) : askWhatToEat(d, "what_to_change");
  }

  async function empty() {
    if (isEmpty) return say(phrases.alreadyEmpty(d.language));
    await basket.empty();
    say(phrases.emptied(d.language));
  }
}

/** Something to look for. A count alone is not. */
const isSearch = (r: Request) => r.items.some((i) => i.dish !== null || i.change === "swap") || r.cuisine !== null || r.restaurant !== null || r.best !== null || r.compared !== null;

const shortened = (text: string) => (text.length > 60 ? `${[...text].slice(0, 57).join("")}...` : text);

/** The change that this text agrees to. A number of the user's own counts only if it is all they said. */
function agreedChange(text: string, change: WishChange): WishChange | null {
  // "Raise it" says nothing about an allergy or a diet.
  if (change.allow || change.anyDiet) return agreesToAllow(text) ? change : null;
  if (typeof change.total === "number" || typeof change.each === "number") {
    if (agreesToRaise(text)) return change;
    const own = onlyLimit(text);
    if (own === null || (typeof change.total === "number" && typeof change.each === "number") || (own.each && typeof change.each !== "number") || (own.order && typeof change.each === "number")) return null;
    return typeof change.each === "number" ? { each: own.amount } : { total: own.amount };
  }
  return agreesToRaise(text) ? change : null;
}

/** "Okay, raise my limit to 900": the whole message is a command to change a limit that is on the record. */
function limitCommand(text: string, w: Wishes): WishChange | null {
  const own = onlyLimit(text);
  if (!own?.command) return null;
  if (own.each || (w.total === null && w.each !== null && !own.order)) return w.each !== null ? { each: own.amount } : null;
  return w.total !== null ? { total: own.amount } : null;
}

/** The same as one sentence beside others: "My limit is 700 from now on. Get me a dosa." Here the model must have read it so too. */
function limitSentence({ statements }: Reading, text: string, w: Wishes): WishChange | null {
  const sentences = text.split(/(?<=[.!।])\s+/);
  if (sentences.length < 2) return null;
  const said = statements.filter((s) => s.kind === "total" || s.kind === "each");
  for (const sentence of sentences) {
    const change = limitCommand(sentence, w), amount = change?.total ?? change?.each;
    if (change && said.length === 1 && said[0].whose === "user" && said[0].direction === "states" && Number(said[0].value) === amount) return change;
  }
  return null;
}

/** Answers and requests to look at the cart hold no wish, so no model needs to read them. */
const isRoutine = (text: string) => isPlainYes(text) || isPlainNo(text) || isShowCommand(text) || isEmptyCommand(text);

/** Only for messages that no model reads. Null: it could be either, so the language of the chat stays. */
const guessLanguage = (text: string): Language | null => (/[\u0900-\u097F]/.test(text) ? "hindi" : /\b(ha+n+|hanji|haanji|ji|kar ?do|karo|theek|thik|nahi|dikhao)\b/i.test(text) ? "hinglish" : null);
