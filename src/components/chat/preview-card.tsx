"use client";

import { useRef, useState, type RefObject } from "react";
import { CONFIRMATION_TTL_MS } from "@/config";
import type { CartOut, OrderOut } from "@/contracts";
import type { Preview } from "@/genie/messages";
import { WarningIcon } from "../icons";
import { foodList, plainWarning, rupees } from "../labels";
import { useDeliberate } from "./deliberate";
import { billArrivedAt } from "./saved-chat";
import { useNow } from "./use-now";

/** How long a bill must be in view before it can be agreed to. The second check asks for a real look. */
const LOOK_MS = { first: 1000, second: 1500 };

type Props = {
  preview: Preview;
  /** Only the newest preview can be acted on. */
  active: boolean;
  /** The live cart no longer matches this bill. */
  changed: boolean;
  onAnswer: (answer: "yes" | "no") => void;
  /** Gets a new bill for the current cart. Resolves to an error message, or null. */
  onRefresh: () => Promise<string | null>;
};

export function PreviewCard({ preview, active, changed, onAnswer, onRefresh }: Props) {
  const { cart, warnings } = preview;
  const second = preview.second && active; // an old warning should not keep shouting
  const now = useNow(active);
  // Counted from its arrival, because this computer's clock may differ from the server's. The server decides in any case.
  const [arrived] = useState(() => billArrivedAt(preview.confirmation_id));
  const left = Math.min(CONFIRMATION_TTL_MS / 1000, Math.max(0, Math.ceil((arrived + CONFIRMATION_TTL_MS - now) / 1000)));
  const total = useRef<HTMLParagraphElement>(null);
  const usable = active && left > 0 && !changed;
  const heading = second ? "Second check: are you sure?" : active ? "Check your bill" : "Earlier bill";

  return (
    <section aria-label={heading} className="max-w-md drop-shadow-md short:max-w-2xl">
      <div className={`torn rounded-t-xl bg-white ${active ? "" : "text-steel-600"}`}>
        {/* It stays at the top while a long bill scrolls below it. */}
        <header className={`sticky top-0 z-10 flex items-center gap-2 rounded-t-xl px-4 py-2 max-[399px]:px-3 max-[399px]:py-1 short:py-1 ${second ? "bg-mirch text-white" : active ? "bg-haldi" : "bg-steel-200"}`}>
          {second && <WarningIcon />}
          <h3 className="title flex-1 text-lg max-[399px]:text-base">{heading}</h3>
          {active && <span className={`text-sm font-semibold whitespace-nowrap ${second ? "max-[399px]:hidden" : ""}`}>Not ordered yet</span>}
        </header>
        <div className="grid gap-3 px-4 pt-3 pb-2 max-[399px]:px-3 short:grid-cols-2 short:items-end short:gap-x-6 short:pt-2 short:pb-0">
          {/* On short screens the dishes stand beside the total and the buttons. */}
          <div className="grid gap-3 short:gap-2">
            <p className="font-bold wrap-anywhere">{cart.restaurant_name}</p>
            <BillLines items={cart.items} contains={(id) => containsOf(preview, id)} />
            {warnings.length > 0 && (
              <ul className={`grid gap-1 rounded-lg p-3 text-sm font-semibold short:p-2 ${second ? "bg-mirch-100 text-mirch" : active ? "bg-haldi-100 text-haldi-900" : "bg-steel-50"}`}>
                {warnings.map((w) => <li key={w} className="wrap-anywhere">{plainWarning(w)}</li>)}
              </ul>
            )}
          </div>
          <div className="grid gap-3 short:gap-2">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 text-sm">
              <dt className="text-steel-600">Deliver to</dt><dd className="wrap-anywhere">{preview.delivery_address}</dd>
              {cart.eta_minutes !== null && <><dt className="text-steel-600">Arrives in</dt><dd>about {cart.eta_minutes} min</dd></>}
              {cart.max_total !== null && <><dt className="text-steel-600">Your limit</dt><dd>{rupees(cart.max_total)}</dd></>}
              {cart.budget !== null && <><dt className="text-steel-600">Your budget</dt><dd>{rupees(cart.budget)}</dd></>}
              {/* Last, so that it is in view with the total and the buttons on the smallest phone too. */}
              {preview.safety && <><dt className="text-steel-600">Leaving out</dt><dd className="font-semibold wrap-anywhere">{foodList(preview.safety.left_out) || "nothing"}</dd></>}
              {preview.safety?.not_checked?.length ? <><dt className="text-steel-600">Not checked</dt><dd className="wrap-anywhere">{foodList(preview.safety.not_checked)}: only dish names</dd></> : null}
            </dl>
            {/* Always right above the buttons, so that every screen can show them together. */}
            <p ref={total} className={`flex justify-between border-t-2 border-dashed border-steel-400 pt-2 font-display font-bold ${second ? "text-3xl text-mirch" : "text-xl"}`}>
              <span>Total</span><span className="tabular-nums">{rupees(cart.total)}</span>
            </p>
            {usable && (
              <Answers second={second} total={cart.total} billTotal={total} onAnswer={onAnswer} left={left} />
            )}
            {active && !usable && <StaleBill reason={changed ? "Your cart has changed since this bill." : "This bill has expired."} onRefresh={onRefresh} />}
          </div>
        </div>
      </div>
    </section>
  );
}

type AnswerProps = { second: boolean; total: number; billTotal: RefObject<HTMLElement | null>; onAnswer: Props["onAnswer"]; left: number };

/** What the user has to do before the buttons work. */
const HINTS = { hidden: "Scroll to see the total and the buttons.", looking: "Check the total first. Ready in a moment.", awake: "" };

/** Each bill gets its own buttons, and they sleep until this bill could be read. A press meant for the one before does nothing. */
function Answers({ second, total, billTotal, onAnswer, left }: AnswerProps) {
  const { ready, state, guard } = useDeliberate<HTMLDivElement>(second ? LOOK_MS.second : LOOK_MS.first, {
    byWords: true, parts: (area) => [billTotal.current, ...area.querySelectorAll("button")],
  });
  const yes = (
    <button key="yes" type="button" aria-disabled={!ready} className={`btn flex-1 ${second ? "btn-mirch" : "btn-leaf"}`} onClick={() => onAnswer("yes")}>
      {second ? `Yes, spend ${rupees(total)}` : "Confirm order"}
    </button>
  );
  const no = <button key="no" type="button" aria-disabled={!ready} className={`btn ${second ? "flex-1" : ""}`} onClick={() => onAnswer("no")}>Not now</button>;
  return (
    <>
      <div {...guard} className="flex flex-wrap gap-2 max-[399px]:[&_.btn]:px-2">{second ? [no, yes] : [yes, no]}</div>
      <p role="status" className="sr-only">{ready ? "You can answer now." : HINTS[state]}</p>
      {/* All lines share one place. If the card changed its height here, the buttons would move and fall asleep again. */}
      <div aria-hidden={!ready} className="grid text-center text-sm tabular-nums max-[399px]:text-xs *:col-start-1 *:row-start-1">
        <p className={ready ? "text-steel-600" : "invisible"}>Valid for {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</p>
        {(["hidden", "looking"] as const).map((s) => <p key={s} className={state === s ? "font-semibold" : "invisible font-semibold"}>{HINTS[s]}</p>)}
      </div>
    </>
  );
}

function StaleBill({ reason, onRefresh }: { reason: string; onRefresh: Props["onRefresh"] }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function refresh() {
    setBusy(true);
    setError(await onRefresh());
    setBusy(false);
  }
  return (
    <div role="status">
      <p className="mb-2 font-semibold">{reason} Nothing was ordered.</p>
      <button type="button" className="btn w-full" onClick={refresh} disabled={busy}>Show an updated bill</button>
      {error && <p className="mt-2 text-sm text-mirch">{error}</p>}
    </div>
  );
}

/** Not known is not the same as none. */
function containsOf({ safety }: Preview, dishId: string) {
  const allergens = safety?.dishes.find((d) => d.dish_id === dishId)?.allergens;
  if (!allergens) return "Allergens not known here";
  return allergens.length > 0 ? `Contains: ${foodList(allergens)}` : "No listed allergens";
}

export function BillLines({ items, contains }: { items: CartOut["items"] | OrderOut["items"]; contains?: (dishId: string) => string }) {
  return (
    <ul className="grid gap-1">
      {items.map((item) => (
        <li key={item.dish_id} className="flex gap-2">
          <span className="w-7 shrink-0 text-steel-600 tabular-nums">{item.quantity} ×</span>
          <span className="min-w-0 flex-1 wrap-anywhere">
            {item.name}
            {contains && <span className="block text-sm text-steel-600">{contains(item.dish_id)}</span>}
          </span>
          <span className="tabular-nums">{rupees(item.line_total)}</span>
        </li>
      ))}
    </ul>
  );
}
