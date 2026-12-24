import type { ChatMessage } from "./messages";

/* One conversation per user, in this tab only. It survives a reload and is cleared on logout. */
const PREFIX = "genie-chat:";

export function loadChat(userId: string): ChatMessage[] {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(PREFIX + userId) ?? "[]");
    return Array.isArray(saved) ? saved.filter((m) => Array.isArray(m?.parts)) : [];
  } catch {
    return [];
  }
}

export function saveChat(userId: string, messages: ChatMessage[]) {
  try {
    sessionStorage.setItem(PREFIX + userId, JSON.stringify(messages));
  } catch {
    // Storage is full or off. The chat still works, it just will not survive a reload.
  }
}

const ARRIVED = `${PREFIX}arrived`;
/** When this browser first saw a bill, by its own clock. Survives a reload, so an old bill does not look new. */
export function billArrivedAt(confirmationId: string): number {
  try {
    const all: Record<string, number> = JSON.parse(sessionStorage.getItem(ARRIVED) ?? "{}");
    all[confirmationId] ??= Date.now();
    sessionStorage.setItem(ARRIVED, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-20))));
    return all[confirmationId];
  } catch {
    return Date.now();
  }
}

export function clearChats() {
  try {
    Object.keys(sessionStorage).filter((key) => key.startsWith(PREFIX)).forEach((key) => sessionStorage.removeItem(key));
  } catch {
    // Storage is off, so there is nothing to clear.
  }
}
