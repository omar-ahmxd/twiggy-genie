import { describe, expect, it } from "vitest";
import { api, db, evalToken, PASSWORD, sessionCookie, signUp, type Json } from "./helpers";

/* The list of personal tokens, and what a revoked one can still do: nothing. profile.test.ts covers creating one. */

type Auth = { cookie?: string; token?: string };
const create = async (auth: Auth): Promise<Json> => (await api("/api/tokens", { ...auth, method: "POST" })).body;
const list = async (auth: Auth): Promise<Json[]> => {
  const reply = await api("/api/tokens", auth);
  expect(reply.status, reply.text).toBe(200);
  return reply.body.tokens;
};
const revoke = (auth: Auth, id: string) => api(`/api/tokens/${id}`, { ...auth, method: "DELETE" });
const mcp = (token: string) => api("/mcp", { token, headers: { Accept: "application/json, text/event-stream" }, body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });

describe("personal tokens", () => {
  it("are listed oldest first, without the token itself", async () => {
    const { cookie } = await signUp();
    expect(await list({ cookie })).toEqual([]);
    const made = [await create({ cookie }), await create({ cookie })];
    const listed = await list({ cookie });
    expect(listed).toEqual(made.map((t) => ({ id: t.id, created_at: expect.any(String), expires_at: t.expires_at })));
    expect(Math.abs(Date.parse(listed[0].created_at) - Date.now())).toBeLessThan(20_000);
    const { text } = await api("/api/tokens", { cookie });
    for (const { token } of made) expect(text).not.toContain(token);
  });
  it("disappear from the list when revoked, and are refused on /mcp and REST while the others work", async () => {
    const { cookie } = await signUp();
    const [gone, kept] = [await create({ cookie }), await create({ cookie })];
    for (const { token } of [gone, kept]) expect([(await mcp(token)).status, (await api("/api/cart", { token })).status]).toEqual([200, 200]);
    expect((await revoke({ cookie }, gone.id)).status).toBe(204);
    expect((await list({ cookie })).map((t) => t.id)).toEqual([kept.id]);
    expect([(await mcp(gone.token)).status, (await api("/api/cart", { token: gone.token })).status, (await api("/api/tokens", { token: gone.token })).status]).toEqual([401, 401, 401]);
    expect([(await mcp(kept.token)).status, (await api("/api/cart", { token: kept.token })).status]).toEqual([200, 200]);
  });
  it("are not listed once expired", async () => {
    const { cookie } = await signUp();
    const { id } = await create({ cookie });
    await db("update tokens set expires_at = now() - interval '1 second' where id = $1", [id]);
    expect(await list({ cookie })).toEqual([]);
  });
  it("belong to one user: another can neither see nor revoke them", async () => {
    const [mine, other] = [await signUp(), await signUp()];
    const theirs = await create(other);
    expect(await list({ cookie: mine.cookie })).toEqual([]);
    const refusal = await revoke({ cookie: mine.cookie }, theirs.id);
    const missing = await revoke({ cookie: mine.cookie }, "00000000-0000-4000-8000-000000000000");
    expect({ status: refusal.status, text: refusal.text }).toEqual({ status: 404, text: missing.text });
    expect((await list({ cookie: other.cookie })).map((t) => t.id)).toEqual([theirs.id]);
    expect((await mcp(theirs.token)).status).toBe(200);
  });
  it("never include a browser session, which cannot be revoked by id either", async () => {
    const { cookie, id, email } = await signUp();
    const second = sessionCookie(await api("/api/auth/login", { body: { email, password: PASSWORD } }));
    await create({ cookie });
    const sessions = await db("select id from tokens where user_id = $1 and kind = 'session'", [id]);
    expect(sessions).toHaveLength(2);
    const listed = (await list({ cookie })).map((t) => t.id);
    expect(listed).toHaveLength(1);
    for (const session of sessions) {
      expect(listed).not.toContain(session.id);
      expect((await revoke({ cookie }, session.id)).status).toBe(404);
    }
    for (const c of [cookie, second]) expect((await api("/api/profile", { cookie: c })).status).toBe(200);
  });
  it("a judge's token is listed, and can revoke itself", async () => {
    const token = await evalToken();
    const [self, ...others] = await list({ token });
    expect(others).toEqual([]);
    expect((await revoke({ token }, self.id)).status).toBe(204);
    expect((await api("/api/tokens", { token })).status).toBe(401);
  });
  it("created 10 at once are all different and all listed", async () => {
    const { cookie } = await signUp();
    const made = await Promise.all(Array.from({ length: 10 }, () => create({ cookie })));
    expect(new Set(made.map((t) => t.token)).size).toBe(10);
    expect((await list({ cookie })).map((t) => t.id).sort()).toEqual(made.map((t) => t.id).sort());
  });
});
