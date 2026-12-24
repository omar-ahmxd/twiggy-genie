import { isIPv6 } from "node:net";

/**
 * Vercel overwrites X-Forwarded-For with the real address, so a client cannot choose it. Anywhere
 * else the header is whatever the client sent, so all callers count as one.
 * https://vercel.com/docs/headers/request-headers#x-forwarded-for
 */
export function clientIp(request: Request, onVercel = process.env.VERCEL === "1"): string {
  if (!onVercel) return "local";
  // Vercel sends one address. If there were more, only the last was added by the nearest proxy.
  const ip = request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim().toLowerCase();
  if (!ip) return "unknown";
  return isIPv6(ip) ? network64(ip) : ip;
}

/** One IPv6 customer owns at least a /64 and can use any address in it, so the whole /64 counts as one. */
function network64(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) return mapped[1];
  const [head, tail] = ip.split("%")[0].split("::").map((half) => (half ? half.split(":") : []));
  const groups = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill("0"), ...tail] : head;
  return `${groups.slice(0, 4).map((group) => parseInt(group, 16).toString(16)).join(":")}::/64`;
}
