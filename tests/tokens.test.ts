import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { DELETE as revoke } from "../src/app/api/tokens/[id]/route";
import { GET as list, POST as create } from "../src/app/api/tokens/route";
import { POST as demo } from "../src/app/api/auth/demo/route";
import { createAuth, type Auth } from "../src/auth/service";
import { profileSchema } from "../src/auth/profile";
import type { Db } from "../src/db/client";
import { tokens } from "../src/db/schema";
import { createLimiter } from "../src/http/limiter";
import { testDb } from "./helpers/db";

/* The cookie store is a variable here, so the real session code runs. */
const { jar } = vi.hoisted(() => ({ jar: { session: undefined as string | undefined } }));
vi.mock("next/headers", () => ({ cookies: async () => ({
  get: () => (jar.session ? { value: jar.session } : undefined), set: (_: string, value: string) => { jar.session = value; }, delete: () => { jar.session = undefined; },
}) }));

const store = globalThis as { twiggyServices?: unknown };
let db: Db, drop: () => Promise<void>, auth: Auth;
beforeAll(async () => {
  ({ db, drop } = await testDb());
  auth = createAuth(db);
  store.twiggyServices = { auth, limiter: createLimiter(db, "s") };
});
afterAll(async () => { delete store.twiggyServices; await drop(); });

const profile = { diet: "veg", city: "Pune", allergens: [] };
const request = (method = "GET", body?: unknown) => new Request("http://test/", { method, body: body === undefined ? undefined : JSON.stringify(body) });
const remove = (id: string) => revoke(request("DELETE"), { params: Promise.resolve({ id }) });
const listed = async () => (await (await list(request(), undefined)).json()).tokens as { id: string }[];

let userId: string;
beforeEach(async () => {
  jar.session = undefined;
  userId = (await (await demo(request("POST", profile))).json()).user.id;
});

it("lists nothing for a new visitor, who has only a session", async () => {
  expect(await db.select().from(tokens).where(eq(tokens.userId, userId))).toMatchObject([{ kind: "session" }]);
  expect(await listed()).toEqual([]);
});
it("lists id, creation and expiry, and never the token or its hash", async () => {
  const made = await (await create(request("POST"), undefined)).json();
  const response = await list(request(), undefined);
  expect(await response.json()).toEqual({ tokens: [{ id: made.id, created_at: expect.stringMatching(/Z$/), expires_at: made.expires_at }] });
});
it("leaves out revoked and expired tokens and those of other users", async () => {
  const [a, b] = [await auth.issueToken(userId), await auth.issueToken(userId)];
  await auth.issueToken(userId, -1);
  await auth.createEvalUser(profileSchema.parse(profile));
  expect((await listed()).map((t) => t.id)).toEqual([a.id, b.id]);
  expect((await remove(a.id)).status).toBe(204);
  expect((await listed()).map((t) => t.id)).toEqual([b.id]);
});
it("does not revoke a session by its id", async () => {
  const [session] = await db.select().from(tokens).where(eq(tokens.userId, userId));
  expect((await remove(session.id)).status).toBe(404);
  expect(await auth.userFromToken(jar.session!)).not.toBeNull();
});
it("treats a token from before the kind column as a session", async () => {
  await db.insert(tokens).values({ userId, tokenHash: "old", expiresAt: new Date(Date.now() + 60_000) });
  expect(await listed()).toEqual([]);
});
it("needs a signed-in user", async () => {
  jar.session = undefined;
  expect((await list(request(), undefined)).status).toBe(401);
});
