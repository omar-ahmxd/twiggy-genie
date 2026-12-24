import { createHmac } from "node:crypto";
import { sql } from "drizzle-orm";
import { RATE_LIMITS } from "../config";
import type { Db } from "../db/client";
import { rateLimits } from "../db/schema";
import { logError } from "./log";

export type LimitName = keyof typeof RATE_LIMITS;
export type Hit = { allowed: boolean; retryAfter: number };

const CLEANUP_CHANCE = 0.01;

/** Anything but a sensible positive number means 1, so a typing error never removes the limits. */
export function limitMultiplier(value = process.env.RATE_LIMIT_MULTIPLIER): number {
  const factor = Number(value);
  return factor > 0 && factor <= 1000 ? factor : 1;
}

/** Counts requests in Postgres, so every serverless instance sees the same numbers. */
export function createLimiter(db: Db, secret: string, multiplier = limitMultiplier()) {
  // Keyed, because a plain hash of an IPv4 address can be reversed by trying all of them.
  const keyFor = (name: LimitName, subject: string) =>
    `${name}:${createHmac("sha256", secret).update(`rate-limit:${name}:${subject}`).digest("base64url")}`;

  const maxOf = (name: LimitName) =>
    name === "chatDay" ? RATE_LIMITS.chatDay.max : Math.max(1, Math.floor(RATE_LIMITS[name].max * multiplier));

  /** `skip locked`: two cleanups at once share the work instead of waiting for each other. */
  const removeExpired = () => db.execute(sql`
    delete from ${rateLimits} where key in
      (select key from ${rateLimits} where reset_at < now() order by reset_at limit 1000 for update skip locked)`);

  return {
    removeExpired,

    /** One statement, so simultaneous requests cannot both take the last place. The database's clock decides. */
    async hit(name: LimitName, subject: string): Promise<Hit> {
      const { rows: [row] } = await db.execute<{ count: number; wait: number }>(sql`
        insert into ${rateLimits} as r (key, count, reset_at)
        values (${keyFor(name, subject)}, 1, now() + make_interval(mins => ${RATE_LIMITS[name].minutes}))
        on conflict (key) do update set
          count = case when r.reset_at <= now() then 1 else r.count + 1 end,
          reset_at = case when r.reset_at <= now() then excluded.reset_at else r.reset_at end
        returning count, ceil(extract(epoch from reset_at - now()))::int as wait`);
      if (Math.random() < CLEANUP_CHANCE) {
        await removeExpired().catch((error) => logError("Rate limit cleanup failed:", error));
      }
      return { allowed: row.count <= maxOf(name), retryAfter: Math.max(1, row.wait) };
    },
  };
}

export type Limiter = ReturnType<typeof createLimiter>;
