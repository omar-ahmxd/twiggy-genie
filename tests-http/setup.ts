import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import type { TestProject } from "vitest/node";
import { buildCopy, startServer, type Running } from "./server";

declare module "vitest" {
  export interface ProvidedContext { server: Running }
}

/** Judges use /mcp first. If it is down, one clear message helps more than a hundred red tests, so nothing else runs. */
async function assertMcpAnswers({ url, log }: Running) {
  const post = (path: string, body: object, headers: Record<string, string> = {}) =>
    fetch(`${url}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  const { token } = await (await post("/api/eval/token", { diet: "nonveg", allergens: [], city: "Bengaluru" })).json() as { token?: string };
  if (!token) throw new Error("STOPPED before the first test: POST /api/eval/token gives no token.");
  const reply = await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }, { Authorization: `Bearer ${token}`, Accept: "application/json, text/event-stream" });
  const text = await reply.text();
  if (reply.status === 200 && /"name":"search_restaurants"/.test(text)) return;
  throw new Error(`STOPPED before the first test: /mcp does not answer tools/list on this production build. It gave ${reply.status}: ${text.slice(0, 300)}\nThe server's log ends with:\n${readFileSync(log, "utf8").slice(-1500)}`);
}

export default async function setup(project: TestProject) {
  const dir = await buildCopy();
  const removeCopy = () => rm(dir, { recursive: true, force: true });
  try {
    const { stop, ...server } = await startServer(dir, { RATE_LIMIT_MULTIPLIER: "100" }); // rate-limits.test.ts tests the real limits
    console.log(`[http] server ${server.url}, process ${server.pid}`);
    await assertMcpAnswers(server).catch(async (error) => { await stop(); throw error; });
    project.provide("server", server);
    return async () => {
      await stop();
      await removeCopy();
    };
  } catch (error) {
    await removeCopy();
    throw error;
  }
}
