"use client";

import { useRef, useState } from "react";
import type { ToolOutput } from "@/contracts";
import type { GenieData } from "@/genie/messages";
import { api } from "../api";
import { Leaf } from "../icons";
import { clock, rupees } from "../labels";
import { useDeliberate } from "./deliberate";
import { BillLines } from "./preview-card";
import { useTracking } from "./use-tracking";

type Order = GenieData["order"];

const STEPS = [
  { status: "PLACED", label: "Placed", now: "Sent to the restaurant" },
  { status: "ACCEPTED", label: "Accepted", now: "The restaurant accepted your order" },
  { status: "PREPARING", label: "Cooking", now: "Your food is being cooked" },
  { status: "OUT_FOR_DELIVERY", label: "On the way", now: "Your food is on the way" },
  { status: "DELIVERED", label: "Delivered", now: "Delivered. Enjoy your meal" },
] as const;

/** `cancelled`: the chat cancelled this order in words. The button on the card and other apps are followed here. */
export function OrderCard({ order, cancelled: cancelledInChat }: { order: Order; cancelled: boolean }) {
  const [cancel, setCancel] = useState<{ state: "idle" | "busy" | "done"; error: string | null }>({ state: "idle", error: null });
  const cancelledHere = cancelledInChat || cancel.state === "done";
  const card = useRef<HTMLElement>(null);
  const { tracking, link } = useTracking(order.id, cancelledHere, card);

  const status = cancelledHere ? "CANCELLED" : tracking?.status ?? order.status;
  const cancelled = status === "CANCELLED";
  const reached = STEPS.findIndex((s) => s.status === status);
  const next = !cancelled ? tracking?.next_status : null;
  const nextStep = STEPS.find((s) => s.status === next?.status);
  const canCancel = status === "PLACED" || status === "ACCEPTED" || status === "PREPARING";

  async function cancelOrder() {
    setCancel({ state: "busy", error: null });
    const { data, error } = await api<ToolOutput<"cancel_order">>(`/api/orders/${encodeURIComponent(order.id)}/cancel`, "POST");
    if (!error) return setCancel({ state: "done", error: null });
    setCancel({ state: "idle", error: data?.reason === "too_late_to_cancel" ? "Too late to cancel: your food has already left the restaurant." : error });
  }

  return (
    <section ref={card} aria-label="Your order" className="max-w-md low:max-w-2xl rounded-xl border-2 border-leaf-800 bg-white">
      <header className={`rounded-t-[10px] px-4 py-3 low:py-1 text-white ${cancelled ? "bg-steel-600" : "bg-leaf-800"}`}>
        <h3 className="title text-lg"><span role="status">{cancelled ? "Order cancelled" : STEPS[reached]?.now}</span></h3>
        <p className="text-sm">
          {cancelled ? "Nothing will be delivered."
            : nextStep && next ? `Next: ${nextStep.label.toLowerCase()}, around ${clock(next.at)}` : `Ordered at ${clock(order.placed_at)}`}
        </p>
      </header>
      <div className="grid gap-3 p-4 low:grid-cols-2 low:items-end low:gap-x-6 low:gap-y-2 low:px-4 low:py-2">
        {!cancelled && <div className="low:col-span-2"><Progress reached={reached} /></div>}
        <div className="grid gap-3 low:gap-1">
          <p className="font-bold wrap-anywhere">{order.restaurant_name}</p>
          <BillLines items={order.items} />
          <p className="flex justify-between border-t-2 border-dashed border-steel-400 pt-2 font-display text-lg font-bold low:pt-1">
            <span>Total</span><span className="tabular-nums">{rupees(order.total)}</span>
          </p>
        </div>
        <div className="grid gap-3 low:gap-2">
          <p className="text-sm text-steel-600 wrap-anywhere">To {order.delivery_address}. Demo order: status follows a simulated clock.</p>
          {link !== "live" && status !== "DELIVERED" && !cancelled && (
            <p role="status" className="text-sm text-haldi-900">
              {link === "reconnecting" ? "Reconnecting to live updates" : "Live updates are not available. Reload the page to try again."}
            </p>
          )}
          {cancel.error && !cancelled && <p role="alert" className="rounded-lg bg-mirch-100 p-3 text-mirch">{cancel.error}</p>}
          {canCancel && <CancelButton busy={cancel.state === "busy"} onCancel={cancelOrder} />}
        </div>
      </div>
    </section>
  );
}

/** The card can appear under a second click on "Confirm order", and that click must not cancel what the first one ordered. */
function CancelButton({ busy, onCancel }: { busy: boolean; onCancel: () => void }) {
  const { ready, guard } = useDeliberate<HTMLDivElement>(1000);
  return (
    <div {...guard} className="grid">
      <button type="button" className="btn" onClick={onCancel} disabled={busy} aria-disabled={!ready}>{busy ? "Cancelling" : "Cancel order"}</button>
    </div>
  );
}

/** A twig that grows one leaf for each step of the order. */
function Progress({ reached }: { reached: number }) {
  return (
    <ol className="grid grid-cols-5 text-center text-[11px] tracking-tight sm:text-xs sm:tracking-normal">
      {STEPS.map((step, i) => {
        const done = i <= reached;
        const current = i === reached && step.status !== "DELIVERED";
        return (
          <li key={step.status} aria-current={i === reached ? "step" : undefined} className={done ? "font-bold text-leaf-800" : "text-steel-600"}>
            <Leaf
              width="26" height="26"
              className={`mx-auto origin-bottom ${done ? "text-leaf-600" : "fill-white stroke-steel-400 stroke-[1.5]"} ${current ? "animate-sway" : ""}`}
            />
            <span aria-hidden className={`mb-1 block h-1 ${done ? "bg-leaf-600" : "bg-steel-200"} ${i === 0 ? "rounded-l-full" : i === 4 ? "rounded-r-full" : ""}`} />
            {step.label}<span className="sr-only">{done ? ", done" : ", not yet"}</span>
          </li>
        );
      })}
    </ol>
  );
}
