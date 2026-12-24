import { useState, type ReactNode } from "react";
import type { CartOut } from "@/contracts";
import type { Preview } from "@/genie/messages";
import { Sprig } from "../icons";
import { withCommas } from "../labels";
import { useDeliberate } from "./deliberate";
import { callsOf, changesSomething, wordsOf, type ChatMessage } from "./messages";
import { OrderCard } from "./order-card";
import { PreviewCard } from "./preview-card";
import { DishOptions, Question } from "./suggestions";
import { ToolTrace } from "./trace";
import type { LiveCart } from "./use-cart";

type Props = {
  message: ChatMessage;
  /** The newest message, with nothing in progress: only its buttons work. */
  active: boolean;
  streaming: boolean;
  live: LiveCart;
  /** Ids of the orders that this chat has cancelled. */
  cancelled: Set<string>;
  onSend: (text: string) => void;
  onRefreshBill: () => Promise<string | null>;
  onReview: () => void;
  onTryAgain: () => void;
};

const linesOf = (cart: CartOut) => cart.items.map((i) => `${i.dish_id}:${i.quantity}`).sort().join();
const isChanged = (preview: Preview, cart: CartOut | null) => cart !== null && linesOf(preview.cart) !== linesOf(cart);

export function UserMessage({ message }: { message: ChatMessage }) {
  return (
    <div className="ml-auto max-w-[85%] animate-rise rounded-2xl rounded-br-sm bg-leaf-800 px-4 py-2 whitespace-pre-wrap text-white wrap-anywhere">
      <span className="sr-only">You said: </span>{withCommas(wordsOf(message))}
    </div>
  );
}

export function GenieReply({ message, active, streaming, live, cancelled, onSend, onRefreshBill, onReview, onTryAgain }: Props) {
  const calls = callsOf(message);
  return (
    <article className="flex animate-rise gap-2 sm:gap-3">
      <GenieMark />
      <div className="grid min-w-0 flex-1 gap-2 pt-1">
        <h2 className="sr-only">Genie replied</h2>
        {calls.length > 0 && <ToolTrace calls={calls} live={streaming} />}
        {message.parts.map((part, i) => {
          switch (part.type) {
            case "text":
              return part.text.trim() && <p key={i} className="max-w-prose text-lg whitespace-pre-wrap wrap-anywhere">{withCommas(part.text.replaceAll("**", ""))}</p>;
            case "data-question":
              return changesSomething(part.data) && active
                ? <Deliberate key={`${i}-guarded`}><Question question={part.data} active={active} onSend={onSend} /></Deliberate>
                : <Question key={i} question={part.data} active={active} onSend={onSend} />;
            case "data-options": return <DishOptions key={i} dishes={part.data.dishes} active={active} onSend={onSend} />;
            case "data-order": return <OrderCard key={i} order={part.data} cancelled={cancelled.has(part.data.id)} />;
            case "data-preview":
              return (
                <PreviewCard
                  key={part.data.confirmation_id} preview={part.data} active={active} changed={isChanged(part.data, live.cart)}
                  onAnswer={onSend} onRefresh={onRefreshBill}
                />
              );
            case "data-blocked": return <BlockedDishes key={i} {...part.data} active={active} live={live} onReview={onReview} />;
            case "data-stopped": return <Stopped key={i} {...part.data} onTryAgain={active ? onTryAgain : null} />;
            default: return null;
          }
        })}
      </div>
    </article>
  );
}

function Deliberate({ children }: { children: ReactNode }) {
  const { ready, guard } = useDeliberate<HTMLDivElement>(1000, {
    byWords: true, parts: (area) => [area.querySelector("p"), area.querySelector("button")],
  });
  return (
    <div {...guard} className={ready ? "" : "[&_button]:cursor-progress [&_button]:opacity-50"}>
      {children}
      <p role="status" className="sr-only">{ready ? "You can answer now." : "You can answer in a moment."}</p>
    </div>
  );
}

/** Stands where the reply will be until its first words or card arrive. */
export function Thinking({ calls }: { calls: ReturnType<typeof callsOf> }) {
  return (
    <div className="flex animate-rise gap-2 sm:gap-3">
      <GenieMark busy />
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 pt-1">
        <p className="text-lg text-steel-600">
          Genie is thinking
          <span aria-hidden className="ml-1 inline-flex gap-1">
            {[0, 1, 2].map((i) => <span key={i} className="size-1.5 animate-hop rounded-full bg-leaf-600" style={{ animationDelay: `${i * 0.15}s` }} />)}
          </span>
        </p>
        {calls.length > 0 && <ToolTrace calls={calls} live />}
      </div>
    </div>
  );
}

function Stopped({ afterBill, onTryAgain }: { afterBill: boolean; onTryAgain: (() => void) | null }) {
  return (
    <div className="flex max-w-prose flex-wrap items-center gap-3 rounded-xl bg-steel-200 px-4 py-2">
      <p className="min-w-40 flex-1">
        <strong>Stopped.</strong>
        {afterBill && onTryAgain && " If you had said yes, the order may already be placed. Trying again will not order it twice."}
      </p>
      {onTryAgain && <button type="button" className="btn" onClick={onTryAgain}>Try again</button>}
    </div>
  );
}

type BlockedProps = { dishes: { id: string; name: string }[]; empty: boolean; active: boolean; live: LiveCart; onReview: () => void };

/** Dishes that must leave the cart before it can be ordered. */
function BlockedDishes({ dishes, empty, active, live, onReview }: BlockedProps) {
  const [error, setError] = useState<string | null>(null);
  if (!active || !live.cart) return null;
  const inCart = new Set(live.cart.items.map((i) => i.dish_id));
  const left = dishes.filter((d) => inCart.has(d.id));
  const remove = async (ids: string[]) => setError(await live.remove(ids));

  if (left.length === 0) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p role="status">Removed. {inCart.size === 0 && "Your cart is empty now."}</p>
        {inCart.size > 0 && <button type="button" className="btn btn-leaf" onClick={onReview}>Show my new bill</button>}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap gap-2">
      {empty ? <button type="button" className="btn" disabled={live.busy} onClick={() => remove(left.map((d) => d.id))}>Empty my cart</button>
        : left.map((d) => <button key={d.id} type="button" className="btn wrap-anywhere" disabled={live.busy} onClick={() => remove([d.id])}>Remove {d.name}</button>)}
      {error && <p role="alert" className="basis-full text-mirch">{error}</p>}
    </div>
  );
}

export const GenieMark = ({ busy }: { busy?: boolean }) => (
  <span aria-hidden className="grid size-9 shrink-0 place-items-center max-[339px]:hidden rounded-full bg-haldi text-leaf-950">
    <Sprig width="22" height="22" className={busy ? "origin-bottom animate-sway" : ""} />
  </span>
);
