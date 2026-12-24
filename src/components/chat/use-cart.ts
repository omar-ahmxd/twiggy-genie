import { useCallback, useEffect, useState } from "react";
import type { CartOut, ToolOutput } from "@/contracts";
import { api } from "../api";
import type { Profile } from "../labels";
import { createFreshness } from "./freshness";
import { explainChange } from "./refusals";

type CartResult = ToolOutput<"view_cart">;

/** The live cart. The server owns it: every change shows what the server answered. */
export function useCart(user: Profile) {
  const [cart, setCart] = useState<CartOut | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [signedOut, setSignedOut] = useState(false);

  const [freshness] = useState(createFreshness);

  /** Reads the cart again. An answer that a newer change has overtaken is not shown. */
  const refresh = useCallback(async () => {
    const isFresh = freshness.startRead();
    const { status, data, error } = await api<CartResult>("/api/cart");
    if (status !== 0) setSignedOut(status === 401);
    if (isFresh()) {
      if (data?.cart) setCart(data.cart);
      setError(status === 401 ? null : error); // the page says it once, with the way back in
    }
    return { status, cart: data?.cart ?? null, error };
  }, [freshness]);

  const showCart = useCallback((next: CartOut) => {
    freshness.changed();
    setCart(next);
  }, [freshness]);

  /** Resolves to the cart after the change, or to what went wrong. */
  async function change(before: CartOut, dishId: string, quantity: number): Promise<{ cart: CartOut; error: string | null }> {
    freshness.changed();
    const { status, data, error } = await api<CartResult & { reason?: string; offending?: string[] }>("/api/cart", "POST", { dish_id: dishId, quantity, mode: "set" });
    if (status === 401) setSignedOut(true);
    if (data?.cart) showCart(data.cart); // some refusals carry the cart too, because this page showed an old one
    const after = data?.cart ?? before;
    if (!error && data?.cart) return { cart: after, error: null };
    return { cart: after, error: data?.reason ? explainChange(data, { cart: before, dishId, quantity, user }) : error };
  }

  async function setQuantity(dishId: string, quantity: number) {
    if (!cart) return;
    setBusy(true);
    setError((await change(cart, dishId, quantity)).error);
    setBusy(false);
  }

  /** Takes these dishes out, or all of them. The server drops the price limit with the last dish. Resolves to a problem, or null. */
  async function remove(dishIds?: string[]): Promise<string | null> {
    setBusy(true);
    // Another tab or app may have changed the cart since it was drawn.
    const latest = await refresh();
    let result = { cart: latest.cart, error: latest.error };
    for (const { dish_id } of latest.cart?.items ?? []) {
      if (dishIds && !dishIds.includes(dish_id)) continue;
      result = await change(result.cart!, dish_id, 0);
      if (!result.cart!.items.some((i) => i.dish_id === dish_id)) result.error = null; // gone already, which is what was wanted
      if (result.error) break;
    }
    setBusy(false);
    return result.error;
  }

  useEffect(() => {
    // The first load is a subscription to the server's state, not derived state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh]);

  return { cart, showCart, error, busy, signedOut, refresh, setQuantity, remove };
}
export type LiveCart = ReturnType<typeof useCart>;
