import { afterEach, expect, it, vi } from "vitest";
import { GET } from "../src/app/api/orders/[id]/events/route";

/* Only what the database answers is replaced. */

const store = globalThis as { twiggyServices?: unknown };
afterEach(() => { delete store.twiggyServices; vi.restoreAllMocks(); });

const soon = () => ({ ok: true, status: "PLACED", next_status: { status: "ACCEPTED", at: new Date().toISOString() } });
function open(track_order: () => Promise<unknown>) {
  store.twiggyServices = { auth: { userFromToken: async () => ({ id: "u" }) }, commerce: { track_order } };
  const abort = new AbortController();
  const request = new Request("http://test/", { headers: { authorization: "Bearer t" }, signal: abort.signal });
  return { abort, response: GET(request, { params: Promise.resolve({ id: "o" }) }) };
}

it("ends the stream when the database fails, so that the browser reconnects", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  let calls = 0;
  const { response } = open(async () => { if (++calls > 2) throw new Error("Failed query"); return soon(); });
  const text = await (await response).text(); // waits for the end of the stream
  expect(text).toContain("event: status");
  expect(text).not.toContain("Failed query");
  expect(log).toHaveBeenCalledOnce();
});

it("stays silent when the browser leaves during a query", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  let calls = 0;
  const lateAnswer = Promise.withResolvers<unknown>();
  const { abort, response } = open(async () => (++calls > 2 ? lateAnswer.promise : soon()));
  const reader = (await response).body!.getReader();
  await reader.read();
  await vi.waitFor(() => expect(calls).toBe(3));
  abort.abort();
  await reader.cancel();
  lateAnswer.resolve(soon()); // now there is nobody to write to
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(log).not.toHaveBeenCalled();
});
