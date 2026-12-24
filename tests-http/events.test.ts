import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { age, api, evalToken, openEvents, ordered, signUp } from "./helpers";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(test: () => boolean, ms: number) {
  for (const end = Date.now() + ms; !test() && Date.now() < end;) await wait(50);
}

describe.concurrent("GET /api/orders/:id/events", () => {
  it("sends the current status at once, uncompressed and uncached", async () => {
    const token = await evalToken();
    const id = await ordered(token);
    const stream = await openEvents(id, { token });
    expect(stream.response.status).toBe(200);
    expect(stream.response.headers.get("content-type")).toBe("text/event-stream");
    expect(stream.response.headers.get("cache-control")).toContain("no-cache");
    expect(stream.response.headers.get("content-encoding")).toBeNull();
    await until(() => stream.events.length > 0, 2000);
    expect(stream.events).toMatchObject([{ event: "status", data: { ok: true, order_id: id, status: "PLACED", next_status: { status: "ACCEPTED" } } }]);
    expect(stream.events[0].after).toBeLessThan(2000);
    stream.close();
  });
  it("reports a cancellation and then ends", async () => {
    const token = await evalToken();
    const id = await ordered(token);
    const stream = await openEvents(id, { token });
    await until(() => stream.events.length > 0, 2000);
    expect((await api(`/api/orders/${id}/cancel`, { token, method: "POST" })).status).toBe(200);
    await Promise.race([stream.done, wait(18_000).then(() => { throw new Error(`still open, events: ${JSON.stringify(stream.events)}`); })]);
    expect(stream.events.map((e) => e.data.status)).toEqual(["PLACED", "CANCELLED"]);
  });
  it("shows a cancellation from another app within 3 seconds", async () => {
    const { cookie } = await signUp();
    const { token } = (await api("/api/tokens", { method: "POST", cookie })).body;
    const id = await ordered(token);
    await age(id, 40); // the next change of status is 80 seconds away
    const stream = await openEvents(id, { cookie });
    await until(() => stream.events.length > 0, 2000);
    await wait(500);
    const started = Date.now();
    const reply = await api("/mcp", { token, headers: { Accept: "application/json, text/event-stream" }, body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "cancel_order", arguments: { order_id: id } } } });
    expect(reply.body.result.structuredContent.status).toBe("CANCELLED");
    await until(() => stream.events.length > 1, 6000);
    expect(stream.events.map((e) => e.data.status)).toEqual(["ACCEPTED", "CANCELLED"]);
    expect(Date.now() - started).toBeLessThan(3000);
    await stream.done;
  });
  it("pushes a change when it happens", async () => {
    const token = await evalToken();
    const id = await ordered(token);
    await age(id, 27);
    const stream = await openEvents(id, { token });
    await until(() => stream.events.length > 1, 8000);
    expect(stream.events.map((e) => e.data.status)).toEqual(["PLACED", "ACCEPTED"]);
    expect(stream.events[1].after).toBeLessThan(5000);
    stream.close();
  });
  it("ends after delivery", async () => {
    const token = await evalToken();
    const id = await ordered(token);
    await age(id, 1198);
    const stream = await openEvents(id, { token });
    await Promise.race([stream.done, wait(8000).then(() => { throw new Error("still open"); })]);
    expect(stream.events.map((e) => e.data.status)).toEqual(["OUT_FOR_DELIVERY", "DELIVERED"]);
  });
  it("sends one event and ends for an order that is already cancelled", async () => {
    const token = await evalToken();
    const id = await ordered(token);
    await api(`/api/orders/${id}/cancel`, { token, method: "POST" });
    const stream = await openEvents(id, { token });
    await Promise.race([stream.done, wait(5000).then(() => { throw new Error("still open"); })]);
    expect(stream.events.map((e) => e.data.status)).toEqual(["CANCELLED"]);
  });
  it("works with the session cookie, as a browser's EventSource sends it", async () => {
    const { cookie } = await signUp();
    const { token } = (await api("/api/tokens", { method: "POST", cookie })).body;
    const stream = await openEvents(await ordered(token), { cookie });
    await until(() => stream.events.length > 0, 2000);
    expect(stream.events).toHaveLength(1);
    stream.close();
  });
  it("answers 404 to another user's order, an unknown one and a malformed id", async () => {
    const [token, other] = [await evalToken(), await evalToken()];
    for (const id of [await ordered(token), randomUUID(), "nope", "%00"]) {
      expect(await api(`/api/orders/${id}/events`, { token: other })).toMatchObject({ status: 404, body: { error: "No such order." } });
    }
  });
  it("keeps serving after 30 readers disconnect abruptly", async () => {
    const token = await evalToken();
    const id = await ordered(token);
    const streams = await Promise.all(Array.from({ length: 30 }, () => openEvents(id, { token })));
    streams.forEach((s) => s.close());
    expect((await api(`/api/orders/${id}`, { token })).status).toBe(200);
  });
});
