import { drizzle } from "drizzle-orm/node-postgres";
import { attachDatabasePool } from "@vercel/functions";
import { Pool, type PoolConfig } from "pg";
import { logError } from "../http/log";
import * as schema from "./schema";

/**
 * On Vercel many instances share one database, and each has its own pool. So the pool is small, gives idle connections
 * back soon, and `attachDatabasePool` closes them before an instance is suspended. Elsewhere that call does nothing.
 * Every lock lives inside one transaction and no session setting is used, so a pooler in transaction mode is fine.
 */
const POOL: PoolConfig = { max: 10, idleTimeoutMillis: 5_000, connectionTimeoutMillis: 8_000, keepAlive: true };

export function createDb(connectionString: string, options: PoolConfig = {}) {
  const pool = new Pool({ ...POOL, ...options, connectionString });
  attachDatabasePool(pool);
  // Without a listener, a connection that drops while idle would crash the process. The pool replaces it.
  pool.on("error", (error) => logError("Idle database connection lost:", error));
  return { db: drizzle(pool, { schema }), close: () => pool.end() };
}

export type Db = ReturnType<typeof createDb>["db"];
