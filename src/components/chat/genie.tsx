"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai/ui";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import type { CartOut, ToolOutput } from "@/contracts";
import { fromLastReply, type GenieData, type Preview } from "@/genie/messages";
import { api } from "../api";
import type { Profile } from "../labels";
import { SessionEnded } from "../session-ended";
import { CartPanel, CartSheet } from "./cart-panel";
import { Composer } from "./composer";
import { consent, watchPresses } from "./deliberate";
import { createFollow } from "./follow";
import { createGate } from "./gate";
import { HouseRules } from "./house-rules";
import { GenieReply, Thinking, UserMessage } from "./message";
import { answeredBill, callsOf, cancelledOrders, changesSomething, forGenie, hasContent, markStopped, orderFor, safetyOf, summarise, withFoundOrder, type ChatMessage, type ChatParts } from "./messages";
import { NewChatChoice } from "./new-chat";
import { blockedIn, explainRefusal, type Refusal } from "./refusals";
import { loadChat, saveChat } from "./saved-chat";
import { ChatSkeleton } from "./skeleton";
import { useCart } from "./use-cart";
import { closeMicrophone, holdsYes, answersChange, useSpeech, type VoiceLanguage } from "./use-voice";
import { MoreExamples, Welcome } from "./welcome";

/** A reply takes a minute at most. After that no order can still come from it. */
const LOOK_AGAIN_MS = [1000, 2000, 3000, 4000, 5000, 10_000, 10_000, 10_000, 10_000, 10_000];
const MESSAGES_SENT = 30; // the server reads fewer than this
class SignedOutError extends Error {}
const transport = new DefaultChatTransport<ChatMessage>({
  api: "/api/chat",
  fetch: async (url, init) => {
    const response = await fetch(url, init);
    if (response.status === 401) throw new SignedOutError();
    return response;
  },
  prepareSendMessagesRequest: ({ messages }) => ({ body: { messages: messages.slice(-MESSAGES_SENT) } }),
});

/** A yes in words that came before its question could be read, or after it was gone. */
const WHY_NOT = {
  looking: "Nothing was sent. Read the question above first, then tap Send.",
  awake: "Nothing was sent. Read the question above first, then tap Send.",
  hidden: "Nothing was sent. Scroll until you see the total and the buttons, or close the keyboard. Then tap Send.",
  gone: "Nothing was sent. This bill can no longer be answered. Ask for a new one.",
};

const never = () => () => {};
/** The saved chat and voice support exist only in the browser, so the chat starts there. */
export function Genie({ user }: { user: Profile }) {
  const inBrowser = useSyncExternalStore(never, () => true, () => false);
  return inBrowser ? <Chat user={user} /> : <ChatSkeleton />;
}

function Chat({ user }: { user: Profile }) {
  const router = useRouter();
  const live = useCart(user);
  const [language, setLanguage] = useState<VoiceLanguage>("en-IN");
  const speech = useSpeech(language);
  const [announcement, setAnnouncement] = useState("");
  const [saved] = useState(() => loadChat(user.id));
  const [askingAboutCart, setAskingAboutCart] = useState(false);
  const [gate] = useState(createGate);

  const { messages, setMessages, sendMessage, regenerate, stop, status, error, clearError } = useChat<ChatMessage>({
    messages: saved,
    transport,
    throttle: 50,
    onData: (part) => { if (part.type === "data-cart") live.showCart(part.data); },
    onFinish: ({ message, isAbort, isError }) => {
      void live.refresh();
      if (isAbort) {
        setMessages(markStopped);
        setAnnouncement("Stopped");
        return;
      }
      if (isError) return;
      tell(message);
    },
  });

  function tell(message: ChatMessage) {
    const summary = summarise(message);
    setAnnouncement(summary);
    if (speech.on && summary) speech.say(summary);
  }

  const busy = status === "submitted" || status === "streaming";
  const last = messages.at(-1);
  const signedOut = live.signedOut || error instanceof SignedOutError;
  const waiting = busy && !hasContent(last);
  // Also true after a reload in the middle of a reply, or after a reply that broke off without a word.
  const unanswered = !busy && last !== undefined && (error !== undefined || !hasContent(last));
  const pending = !busy && last?.role === "assistant" ? fromLastReply(forGenie(messages), "preview") : null;
  const cancelled = cancelledOrders(messages);
  const hasItems = (live.cart?.items.length ?? 0) > 0;
  const log = useRef<HTMLDivElement>(null);
  const jumpToEnd = useStickToBottom(log, messages.length > 0);

  // Speech must know about a bill before it is drawn: from the request until the page shows the answer.
  const billComing = useRef(false);
  useEffect(() => { billComing.current = false; }, [messages]);

  // Every press on the page counts for the rule about agreeing, see consent-rule.ts.
  useEffect(watchPresses, []);
  const asked = !busy && last?.role === "assistant" ? fromLastReply(forGenie(messages), "question") : null;
  const openChange = asked !== null && changesSomething(asked);

  // The reply to a bill is missing. Only the list of orders can tell whether a yes went through.
  const bill = unanswered && !signedOut ? answeredBill(messages) : null;
  const [checkedBill, setCheckedBill] = useState<{ id: string; again: boolean } | null>(null);
  useEffect(() => {
    if (!bill) return;
    let timer = 0, left = false;
    // The server may still be working on the yes, so one look is not enough.
    async function find([wait, ...later]: number[]) {
      const { data, error } = await api<{ orders: GenieData["order"][] }>("/api/orders");
      if (left) return;
      const order = data && !error ? orderFor(data.orders, bill!) : undefined;
      if (order) {
        clearError();
        setMessages((all) => withFoundOrder(all, order));
        return setAnnouncement("The connection broke, but your order was placed.");
      }
      if (wait) timer = window.setTimeout(() => void find(later), wait);
      if (data && !error) setCheckedBill({ id: bill!.confirmation_id, again: wait !== undefined });
    }
    void find(LOOK_AGAIN_MS);
    return () => { left = true; clearTimeout(timer); };
  }, [bill, clearError, setMessages]);

  useEffect(() => {
    // A half-finished reply is not saved, so that a reload offers to ask again.
    saveChat(user.id, busy ? messages.slice(0, messages.findLastIndex((m) => m.role === "user") + 1) : messages);
  }, [user.id, messages, busy]);

  // The user may come back from another tab or app that changed the cart, the profile or the session.
  const { refresh } = live;
  useEffect(() => {
    let last = 0;
    async function onReturn() {
      if (document.visibilityState !== "visible" || Date.now() - last < 1000) return; // both events come together
      last = Date.now();
      const { status } = await refresh();
      // If the session is gone, this page explains it. Rendering again would only show the landing page.
      if (status === 200) router.refresh();
    }
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [refresh, router]);

  /**
   * All words to Genie go through here: typed, spoken, chips and the buttons of a bill. A yes to an open question needs an
   * agreement by the one rule. Everything goes through one gate, which is shut while other work is still running.
   */
  function send(text: string): { sent: boolean; why?: string } {
    // A bill from "Review and order" or "refresh" is in the store before it is drawn, so `pending` of this render can be
    // null, or still the old bill. Nobody has seen the new one, so no yes counts until it is drawn and awake.
    if (billComing.current && holdsYes(text)) return { sent: false, why: WHY_NOT.looking };
    const agrees = (pending !== null && holdsYes(text)) || (openChange && answersChange(text));
    if (agrees && !consent.agreesInWords()) return { sent: false, why: WHY_NOT[consent.openState() ?? "gone"] };
    const sent = !busy && gate(async () => {
      closeMicrophone();
      speech.hush();
      setAnnouncement("");
      setAskingAboutCart(false);
      clearError();
      jumpToEnd();
      await sendMessage({ text });
    });
    return { sent };
  }

  const tryAgain = () => gate(async () => {
    closeMicrophone();
    setAnnouncement("");
    jumpToEnd();
    await regenerate();
  });

  /** A bill straight from the server, without the model. Confirming it works as usual. */
  async function fetchBill(): Promise<{ parts: ChatParts } | { problem: string }> {
    const { data, error } = await api<ToolOutput<"preview_order">>("/api/orders/preview", "POST", {});
    const { cart } = await live.refresh();
    if (data?.ok) {
      const menu = (await menuOf(data.cart!)) ?? [];
      const preview: Preview = {
        cart: data.cart!, delivery_address: data.delivery_address!, confirmation_id: data.confirmation_id!,
        expires_at: data.expires_at!, warnings: data.warnings ?? [], second: false,
        safety: safetyOf(data.cart!, menu, user, messages),
      };
      return { parts: [{ type: "data-preview", data: preview }] };
    }
    if (!data?.reason || !cart) return { problem: error ?? "This cart cannot be ordered." };
    return { parts: await refusalParts(data, cart) };
  }

  /** Says which dishes are in the way, with a button for each. */
  async function refusalParts(refusal: Refusal, cart: CartOut): Promise<ChatParts> {
    const unsafe = refusal.reason === "allergen" || refusal.reason === "diet";
    const menu = (unsafe && await menuOf(cart)) || [];
    const blocked = blockedIn(cart, menu);
    const text = { type: "text" as const, text: explainRefusal(refusal, { cart, blocked, user }) };
    const empty = refusal.reason === "restaurant_closed";
    const dishes = empty ? cart.items.map((i) => ({ id: i.dish_id, name: i.name })) : blocked.map(({ id, name }) => ({ id, name }));
    return dishes.length > 0 ? [text, { type: "data-blocked", data: { dishes, empty } }] : [text];
  }

  async function refreshBill() {
    closeMicrophone();
    billComing.current = true;
    const result = await fetchBill();
    if ("problem" in result) {
      billComing.current = false;
      return result.problem;
    }
    setMessages((all) => all.map((m) => (m.id !== last?.id ? m : { ...m, parts: m.parts.flatMap((p) => (p.type === "data-preview" ? result.parts : [p])) })));
    return null;
  }

  const reviewCart = () => gate(async () => {
    closeMicrophone();
    billComing.current = true;
    const result = await fetchBill();
    clearError();
    const reply: ChatMessage = { id: crypto.randomUUID(), role: "assistant", parts: "problem" in result ? [{ type: "text", text: result.problem }] : result.parts };
    setMessages((all) => [...all, { id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text: "Show me my order" }] }, reply]);
    tell(reply);
    jumpToEnd();
  });

  function startChat() {
    speech.hush();
    clearError();
    setAnnouncement("");
    setAskingAboutCart(false);
    setMessages([]);
    log.current?.focus({ preventScroll: true }); // the button that was pressed is gone or disabled now
  }

  async function startFresh() {
    const problem = await live.remove();
    if (!problem) startChat();
    return problem;
  }

  const cartProps = { live, locked: busy, onReview: reviewCart };
  return (
    <div className="grid h-[calc(100dvh-var(--header))] lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="flex min-h-0 min-w-0 flex-col">
        <HouseRules
          user={user} disabled={busy || (messages.length === 0 && !hasItems)} asking={hasItems ? askingAboutCart : null}
          onNewChat={() => (hasItems ? setAskingAboutCart(!askingAboutCart) : startChat())}
        />
        {askingAboutCart && hasItems && !busy && (
          <NewChatChoice cart={live.cart!} onFresh={startFresh} onKeep={startChat} onClose={() => setAskingAboutCart(false)} />
        )}
        <div ref={log} role="region" aria-label="Conversation" tabIndex={0} className="min-h-0 flex-1 overflow-y-auto [overflow-anchor:none] px-3 -outline-offset-4 sm:px-6">
          <div className="mx-auto flex min-h-full max-w-3xl flex-col gap-5 py-5 max-sm:py-3 short:gap-3 short:py-2">
            {messages.length === 0 ? <Welcome user={user} cart={live.cart} onSend={send} /> : <h1 className="sr-only">Chat with Genie</h1>}
            {messages.map((message, i) => {
              const newest = i === messages.length - 1;
              if (message.role === "user") return <UserMessage key={message.id} message={message} />;
              if (!hasContent(message)) return null; // "Genie is thinking" or "Try again" stands in for it
              return (
                <GenieReply
                  key={message.id} message={message} active={newest && !busy && !error} streaming={newest && busy}
                  live={live} cancelled={cancelled} onSend={send} onRefreshBill={refreshBill} onReview={reviewCart} onTryAgain={tryAgain}
                />
              );
            })}
            {waiting && <Thinking calls={callsOf(last)} />}
            {unanswered && !signedOut && (
              <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl bg-mirch-100 p-4">
                <p className="min-w-48 flex-1">{whatHappened(error, bill !== null, checkedBill?.id === bill?.confirmation_id ? checkedBill : null)}</p>
                <button type="button" className="btn" onClick={tryAgain}>Try again</button>
              </div>
            )}
            {signedOut && <SessionEnded user={user} />}
          </div>
        </div>
        <p role="status" className="sr-only">{busy ? "Genie is thinking" : announcement}</p>
        {messages.length > 0 && !pending && !signedOut && !askingAboutCart && <MoreExamples user={user} cart={live.cart} busy={busy} onSend={send} />}
        <div className="short:flex short:items-center short:border-t short:border-steel-200 short:bg-white">
          <CartSheet {...cartProps} />
          <Composer
            busy={busy} awaitingAnswer={pending !== null} billOpenNow={() => billComing.current} language={language} onLanguage={setLanguage}
            speech={speech} onSend={send} onStop={() => void stop()}
          />
        </div>
      </div>
      <aside aria-label="Your cart" className="hidden overflow-y-auto border-l border-steel-200 bg-white p-5 lg:block">
        <h2 className="title mb-3 text-2xl">Your cart</h2>
        <CartPanel {...cartProps} />
      </aside>
    </div>
  );
}

const menuOf = async (cart: CartOut) => (await api<ToolOutput<"get_menu">>(`/api/restaurants/${cart.restaurant_id}/menu`)).data?.dishes;

/** The server sends either a sentence, or JSON with an `error` field. Anything else is a broken connection. */
function readable({ message }: Error): string {
  try {
    const parsed: unknown = JSON.parse(message);
    if (parsed && typeof parsed === "object" && "error" in parsed) return String(parsed.error);
  } catch {
    if (message.startsWith("Genie ")) return message;
  }
  return "The connection was lost.";
}

/** Nothing is said to be safe, or not ordered, that was not looked up. */
function whatHappened(error: Error | undefined, afterBill: boolean, checked: { again: boolean } | null): string {
  const start = error ? readable(error) : "Genie did not finish that reply.";
  if (!afterBill) return start;
  const found = !checked ? "If you had said yes, the order may already be placed."
    : checked.again ? "No order from this bill was found yet. Still looking." : "No order from this bill was found just now.";
  return `${start.replace(" Your cart is safe.", "")} ${found} Trying again will not order it twice.`;
}

const BACK_KEYS = ["ArrowUp", "PageUp", "Home"];

/** Follows new content, unless the reader has scrolled up. */
function useStickToBottom(ref: RefObject<HTMLDivElement | null>, started: boolean) {
  const [follow] = useState(createFollow);

  useEffect(() => {
    if (!started) return; // the welcome page reads from the top
    const box = ref.current!;
    const now = () => ({ top: box.scrollTop, height: box.scrollHeight, view: box.clientHeight });
    // Watching the size also covers cards that grow later, such as an order that changes status.
    const observer = new ResizeObserver(() => {
      if (follow.following()) box.scrollTop = box.scrollHeight;
      follow.resized(now());
    });
    observer.observe(box);
    observer.observe(box.firstElementChild!);

    const life = new AbortController(), options = { passive: true, signal: life.signal };
    box.addEventListener("scroll", () => follow.scrolled(now()), options);
    box.addEventListener("wheel", (e) => { if (e.deltaY < 0) follow.readUp(now()); }, options);
    box.addEventListener("keydown", (e) => { if (BACK_KEYS.includes(e.key)) follow.readUp(now()); }, options);
    box.addEventListener("touchstart", (e) => follow.touch(e.touches[0].clientY, now()), options);
    box.addEventListener("touchmove", (e) => follow.touchMoved(e.touches[0].clientY, now()), options);
    for (const name of ["touchend", "touchcancel"]) box.addEventListener(name, () => follow.touchEnded(now()), options);
    return () => { observer.disconnect(); life.abort(); };
  }, [ref, started, follow]);

  /** After sending: go to the end, and keep keyboard focus if the pressed button is gone. */
  return () => {
    follow.start();
    if (ref.current?.contains(document.activeElement)) ref.current.focus({ preventScroll: true });
  };
}
