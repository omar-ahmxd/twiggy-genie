"use client";

import { useEffect, useRef, useState } from "react";
import { BagIcon, BinIcon, ChevronIcon, CloseIcon, MinusIcon, PlusIcon } from "../icons";
import { rupees } from "../labels";
import type { LiveCart } from "./use-cart";

const MAX_QUANTITY = 20;

type Props = { live: LiveCart; locked: boolean; onReview: () => void };

export function CartPanel({ live, locked, onReview }: Props) {
  const { cart, error, busy, signedOut, setQuantity } = live;
  if (signedOut) return <p className="text-steel-600">Your session has ended, so your cart cannot be shown.</p>;
  if (!cart) return <p className="text-steel-600">{error ?? "Loading your cart"}</p>;
  const limit = cart.max_total ?? cart.budget;
  const over = limit !== null && cart.total > limit;
  const disabled = busy || locked;

  return (
    <div className="grid gap-4">
      {error && <p role="alert" className="rounded-lg bg-mirch-100 p-3 text-sm text-mirch">{error}</p>}
      {cart.items.length === 0 ? (
        <p className="text-steel-600">Your cart is empty. Tell Genie what you feel like eating, and it fills up here.</p>
      ) : (
        <>
          <p className="font-bold wrap-anywhere">{cart.restaurant_name}</p>
          <ul className="grid gap-4">
            {cart.items.map((item) => (
              <li key={item.dish_id}>
                <div className="flex justify-between gap-3">
                  <span className="min-w-0 leading-tight font-semibold wrap-anywhere">{item.name}</span>
                  <span className="tabular-nums">{rupees(item.line_total)}</span>
                </div>
                <div className="mt-1 flex items-center justify-between">
                  <div role="group" aria-label={`Quantity of ${item.name}`} className="flex items-center rounded-lg border border-steel-400">
                    <button type="button" className="icon-btn" aria-label={`One less ${item.name}`} disabled={disabled} onClick={() => setQuantity(item.dish_id, item.quantity - 1)}><MinusIcon /></button>
                    <span className="w-6 text-center font-bold tabular-nums">{item.quantity}</span>
                    <button type="button" className="icon-btn" aria-label={`One more ${item.name}`} disabled={disabled || item.quantity >= MAX_QUANTITY} onClick={() => setQuantity(item.dish_id, item.quantity + 1)}><PlusIcon /></button>
                  </div>
                  <button type="button" className="icon-btn text-steel-600" aria-label={`Remove ${item.name}`} disabled={disabled} onClick={() => setQuantity(item.dish_id, 0)}><BinIcon /></button>
                </div>
              </li>
            ))}
          </ul>
          <div className="border-t-2 border-dashed border-steel-400 pt-3">
            <p className="flex justify-between font-display text-xl font-bold"><span>Total</span><span className="tabular-nums">{rupees(cart.total)}</span></p>
            {limit !== null && (
              <p className={`text-sm ${over ? "font-semibold text-mirch" : "text-steel-600"}`}>
                {over ? `${rupees(cart.total - limit)} over` : `${rupees(limit - cart.total)} left of`} your {rupees(limit)} {cart.max_total !== null ? "limit" : "budget"}
              </p>
            )}
            {cart.eta_minutes !== null && <p className="text-sm text-steel-600">Arrives in about {cart.eta_minutes} min</p>}
          </div>
          <button type="button" className="btn btn-leaf" disabled={disabled} onClick={onReview}>Review and order</button>
        </>
      )}
    </div>
  );
}

/** A second tap of a double tap comes within this time, also on a slow phone. */
const SHIELD_MS = 600;

/** Phones: a bar above the message box that opens the cart as a bottom sheet. */
export function CartSheet(props: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cart = props.live.cart;
  const count = cart?.items.reduce((sum, i) => sum + i.quantity, 0) ?? 0;
  // When it closes, it is invisible at once, but it still catches taps for a moment. So the second tap of a double tap
  // never reaches what is behind it.
  const [closing, setClosing] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  function close() {
    setClosing(true);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => dialog.current?.close(), SHIELD_MS);
  }
  return (
    <div className="lg:hidden short:shrink-0">
      <button type="button" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()} className="flex min-h-11 w-full items-center gap-2 border-t border-steel-200 bg-white px-4 font-semibold short:border-0 short:pr-1">
        <BagIcon />
        <span className="flex-1 text-left">{props.live.signedOut ? "Cart" : count === 0 ? "Cart is empty" : `Cart: ${count} ${count === 1 ? "item" : "items"}`}</span>
        {count > 0 && !props.live.signedOut && <span className="tabular-nums">{rupees(cart!.total)}</span>}
        <ChevronIcon className="rotate-180" />
      </button>
      <dialog
        ref={dialog} aria-label="Your cart"
        onClose={() => { clearTimeout(timer.current); setClosing(false); }}
        onPointerDownCapture={() => { if (closing) close(); }}
        onClickCapture={(e) => {
          if (closing || e.target === e.currentTarget) { e.stopPropagation(); close(); }
        }}
        className={`mt-auto mb-0 max-h-[80dvh] w-full max-w-none rounded-t-2xl bg-white text-ink ${closing ? "opacity-0 backdrop:bg-transparent" : "backdrop:bg-ink/60"}`}
      >
        <div className="p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="title text-xl">Your cart</h2>
            <button type="button" className="icon-btn" aria-label="Close cart" onClick={close}><CloseIcon /></button>
          </div>
          <CartPanel {...props} onReview={() => { close(); props.onReview(); }} />
        </div>
      </dialog>
    </div>
  );
}
