import { services } from "../server";
import { clientIp } from "./client-ip";
import type { LimitName } from "./limiter";
import { logError } from "./log";

const EVERYONE = "everyone";
const MESSAGES: Record<LimitName, string> = {
  chatUser: "You have sent Genie a lot of messages.",
  chatIp: "Genie has had a lot of messages from your network this hour.",
  chatIpDay: "Genie has had a lot of messages from your network today.",
  chatDay: "Genie has reached its message limit for today. Your cart, your orders and the MCP server still work.",
  loginEmail: "Too many attempts to log in to this account.",
  loginIp: "Too many attempts to log in from your network.",
  signup: "Too many new accounts from your network.",
  demo: "Too many demo accounts from your network.",
  evalToken: "Too many test tokens from your network.",
  traps: "Too many trap runs from your network.",
};

function waitText(seconds: number): string {
  const [count, unit] = seconds < 60 ? [seconds, "second"] : seconds < 3600 ? [Math.ceil(seconds / 60), "minute"] : [Math.ceil(seconds / 3600), "hour"];
  return `Please try again in ${count} ${unit}${count === 1 ? "" : "s"}.`;
}

const refuse = (status: number, error: string, retryAfter: number) =>
  Response.json({ error, retry_after_seconds: retryAfter }, { status, headers: { "Retry-After": String(retryAfter) } });

/** In order, and stops at the first refusal, so a refused caller does not use up a limit shared with others. */
async function check(...limits: [name: LimitName, subject: string][]): Promise<Response | null> {
  for (const [name, subject] of limits) {
    const { allowed, retryAfter } = await services().limiter.hit(name, subject);
    if (!allowed) return refuse(429, `${MESSAGES[name]} ${waitText(retryAfter)}`, retryAfter);
  }
  return null;
}

/** A broken limiter must not lock people out of routes that cost nothing. */
async function checkOrAllow(...limits: Parameters<typeof check>): Promise<Response | null> {
  try {
    return await check(...limits);
  } catch (error) {
    logError("Rate limiter failed, request allowed:", error);
    return null;
  }
}

/* Each function returns the refusal to send, or null to go on. */

export const limitByIp = (request: Request, name: "signup" | "demo" | "evalToken" | "traps") =>
  checkOrAllow([name, clientIp(request)]);

export const limitLogin = (request: Request, email: string) =>
  checkOrAllow(["loginIp", clientIp(request)], ["loginEmail", email]);

/** Chat costs money, so when the limits cannot be checked the answer is no. */
export async function limitChat(request: Request, userId: string): Promise<Response | null> {
  try {
    return await check(["chatUser", userId], ["chatIp", clientIp(request)], ["chatIpDay", clientIp(request)], ["chatDay", EVERYONE]);
  } catch (error) {
    logError("Rate limiter failed, chat refused:", error);
    return refuse(503, "Genie cannot answer just now. Your cart is safe. Please try again in a minute.", 60);
  }
}
