import { inspect } from "node:util";
import { afterEach, expect, it, vi } from "vitest";
import { GET } from "../src/app/api/orders/[id]/events/route";

/* An order can be cancelled from another app. Only what the database answers is replaced. */
const store = globalThis as { twiggyServices?: unknown };
afterEach(() => { delete store.twiggyServices; });

function open(track_order: () => unknown) {
  store.twiggyServices = { auth: { userFromToken: async () => ({ id: "u" }) }, commerce: { track_order: async () => track_order() } };
  const abort = new AbortController();
  const request = new Request("http://test/", { headers: { authorization: "Bearer t" }, signal: abort.signal });
  return { abort, response: GET(request, { params: Promise.resolve({ id: "o" }) }) };
}
const inTenMinutes = () => new Date(Date.now() + 600_000).toISOString();

it("tells an open page about a cancellation within three seconds", async () => {
  const started = Date.now();
  const { response } = open(() => (Date.now() - started < 200 ? { ok: true, status: "PREPARING", next_status: { status: "OUT_FOR_DELIVERY", at: inTenMinutes() } } : { ok: true, status: "CANCELLED", next_status: null }));
  expect(await (await response).text()).toContain('"status":"CANCELLED"');
  expect(Date.now() - started).toBeLessThan(3000);
}, 20_000);

it("asks the database less often once the order can no longer be cancelled", async () => {
  let calls = 0;
  const { abort, response } = open(() => { calls++; return { ok: true, status: "OUT_FOR_DELIVERY", next_status: { status: "DELIVERED", at: inTenMinutes() } }; });
  await response;
  await new Promise((r) => setTimeout(r, 5000));
  abort.abort();
  expect(calls).toBe(2); // one for the 404 check, one for the first event
}, 20_000);

it("logs a database error without the values in it", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  let calls = 0;
  const { response } = open(() => {
    if (calls++ === 0) return { ok: true, status: "PLACED", next_status: null };
    throw Object.assign(new Error("Failed query: select address from orders\nparams: 17 Asha Gardens"), { query: "select address from orders" });
  });
  expect((await response).status).toBe(200);
  await (await response).text();
  const logged = inspect(log.mock.calls, { depth: 9 }); // as a terminal would show it
  log.mockRestore();
  expect(logged).toContain("Order events stopped");
  expect(logged).not.toContain("Asha Gardens");
});
