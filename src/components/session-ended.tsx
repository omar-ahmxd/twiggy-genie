"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useState } from "react";
import { api } from "./api";
import type { Profile } from "./labels";

/** Shown in the chat when the session is gone. Demo users have no password, so logging in cannot be the only way on. */
export function SessionEnded({ user }: { user: Profile }) {
  const router = useRouter();
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const isDemo = user.email === null;

  async function startDemo() {
    setState({ busy: true, error: null });
    const { diet, allergens, city, budget } = user;
    const { error } = await api("/api/auth/demo", "POST", { diet, allergens, city, budget });
    setState({ busy: error === null, error }); // still busy until the new user's page replaces this one
    if (!error) router.refresh();
  }

  const demo = (
    <button type="button" className={isDemo ? "btn btn-leaf" : "btn"} onClick={startDemo} disabled={state.busy}>
      {state.busy ? "Starting" : "Start a new demo"}
    </button>
  );
  return (
    <div role="alert" className="grid gap-3 rounded-xl bg-haldi-100 p-4 text-haldi-900">
      <p>
        <strong>{isDemo ? "This demo has ended." : "You have been logged out."}</strong>{" "}
        {isDemo ? "Start a new one with the same diet, allergies and budget, or log in to your own account."
          : "Log in again to go on with your cart, or try a demo with the same diet, allergies and budget."}
      </p>
      <div className="flex flex-wrap gap-2">
        {isDemo && demo}
        <Link href="/login" className={isDemo ? "btn" : "btn btn-leaf"}>{isDemo ? "Log in" : "Log in again"}</Link>
        {!isDemo && demo}
      </div>
      {state.error && <p className="text-mirch">{state.error}</p>}
    </div>
  );
}
