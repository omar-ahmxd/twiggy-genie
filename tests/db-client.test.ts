import { sql } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { createDb } from "../src/db/client";
import { admin, TEMPLATE_URL } from "./helpers/db";

it("survives the server dropping an idle connection", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const url = new URL(TEMPLATE_URL);
  url.pathname = "/postgres"; // the template database must stay free of connections
  const { db, close } = createDb(url.href);
  const pid = async () => Number((await db.execute(sql`select pg_backend_pid() as pid`)).rows[0].pid);
  const first = await pid();
  await admin(`select pg_terminate_backend(${first})`);
  await vi.waitFor(() => expect(log).toHaveBeenCalled());
  expect(await pid()).not.toBe(first);
  await close();
  log.mockRestore();
});
