import { useState } from "react";
import type { CartOut } from "@/contracts";
import { rupees } from "../labels";
import { useDeliberate } from "./deliberate";

export const CHOICE_ID = "new-chat-choice";

type Props = {
  cart: CartOut;
  /** Resolves to a problem, or null when the new chat has started. */
  onFresh: () => Promise<string | null>;
  onKeep: () => void;
  onClose: () => void;
};

/** A cart outlives the chat that filled it, so the user decides what happens to it. */
export function NewChatChoice({ cart, onFresh, onKeep, onClose }: Props) {
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const { ready, guard } = useDeliberate<HTMLDivElement>(700); // "Start fresh" empties the cart
  const count = cart.items.reduce((sum, i) => sum + i.quantity, 0);

  async function startFresh() {
    setState({ busy: true, error: null });
    setState({ busy: false, error: await onFresh() });
  }

  return (
    <div
      id={CHOICE_ID} role="group" aria-label="New chat" onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}
      className="flex flex-wrap items-center gap-2 border-b border-steel-200 bg-haldi-100 px-3 py-2 sm:px-6"
    >
      <p className="min-w-48 flex-1 text-haldi-900">
        Your cart still has {count} {count === 1 ? "item" : "items"}{cart.max_total !== null && ` and a ${rupees(cart.max_total)} limit`}.
      </p>
      <div className="flex gap-2">
        <div {...guard}>
          <button type="button" className="btn btn-leaf" aria-disabled={!ready} disabled={state.busy} onClick={startFresh}>{state.busy ? "Emptying" : "Start fresh"}</button>
        </div>
        <button type="button" className="btn" disabled={state.busy} onClick={onKeep}>Keep my cart</button>
      </div>
      {state.error && <p role="alert" className="basis-full text-mirch">{state.error}</p>}
    </div>
  );
}
