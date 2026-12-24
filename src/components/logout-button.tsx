"use client";

import { useState } from "react";
import { api } from "./api";
import { clearChats } from "./chat/saved-chat";
import { ExitIcon } from "./icons";
import { useEnterHome } from "./use-enter-home";

export function LogoutButton({ className }: { className: string }) {
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const enterHome = useEnterHome();
  async function logOut() {
    setState("busy");
    const { error } = await api("/api/auth/logout", "POST");
    if (error) return setState("failed");
    clearChats();
    enterHome();
  }
  return (
    <button type="button" onClick={logOut} disabled={state === "busy"} className={className}>
      <ExitIcon />
      <span className="sr-only sm:not-sr-only sm:ml-1">Log out</span>
      {state === "failed" && <span role="alert" className="ml-1 text-sm text-mirch">Failed. Retry</span>}
    </button>
  );
}
