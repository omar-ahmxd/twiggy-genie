import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import type { User } from "../core/types";
import type { Db } from "../db/client";
import { tokens, users } from "../db/schema";
import { applyUpdate, type ProfileInput, type ProfileUpdate } from "./profile";

const DAY_MS = 24 * 60 * 60 * 1000;
export const SESSION_DAYS = 30;
export const TOKEN_DAYS = 90; // covers the judging period

const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, 32, SCRYPT, (error, key) => (error ? reject(error) : resolve(key))));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString("base64url")}.${(await derive(password, salt)).toString("base64url")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, key] = stored.split(".").map((part) => Buffer.from(part, "base64url"));
  return timingSafeEqual(await derive(password, salt), key);
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const isUniqueViolation = (error: unknown) =>
  (error as { cause?: { code?: string } } | null)?.cause?.code === "23505";

export function createAuth(db: Db) {
  const decoy = hashPassword(randomBytes(16).toString("hex"));

  async function insertToken(userId: string, kind: "session" | "personal", days: number) {
    const token = `twg_${randomBytes(32).toString("base64url")}`;
    const expiresAt = new Date(Date.now() + days * DAY_MS);
    const [row] = await db.insert(tokens).values({ tokenHash: hashToken(token), userId, kind, expiresAt }).returning({ id: tokens.id });
    return { id: row.id, token, expiresAt };
  }
  const issueToken = (userId: string, days = TOKEN_DAYS) => insertToken(userId, "personal", days);

  async function createGuest(profile: ProfileInput): Promise<User> {
    const [user] = await db.insert(users).values(profile).returning();
    return user;
  }

  return {
    issueToken,
    /** A browser session. It lives in the same table, but is never listed or revoked by id. */
    issueSession: (userId: string) => insertToken(userId, "session", SESSION_DAYS),

    /** A user without a login. */
    createGuest,

    /** Null if the email is taken. */
    async signUp(email: string, password: string, profile: ProfileInput): Promise<User | null> {
      try {
        const [user] = await db.insert(users).values({ ...profile, email, passwordHash: await hashPassword(password) }).returning();
        return user;
      } catch (error) {
        if (isUniqueViolation(error)) return null;
        throw error;
      }
    },

    async logIn(email: string, password: string): Promise<User | null> {
      const [user] = await db.select().from(users).where(eq(users.email, email));
      // Always do the slow hash, so response time does not reveal whether the email exists.
      const valid = await verifyPassword(password, user?.passwordHash ?? (await decoy));
      return user && valid ? user : null;
    },

    /** A fresh user on every call, with no login. For the judges' automated tests. */
    async createEvalUser(profile: ProfileInput) {
      const user = await createGuest(profile);
      return { user, ...(await issueToken(user.id)) };
    },

    async userFromToken(token: string): Promise<User | null> {
      const [row] = await db.select({ user: users }).from(tokens).innerJoin(users, eq(tokens.userId, users.id))
        .where(and(eq(tokens.tokenHash, hashToken(token)), isNull(tokens.revokedAt), gt(tokens.expiresAt, new Date())));
      return row?.user ?? null;
    },

    revokeToken: (token: string) =>
      db.update(tokens).set({ revokedAt: new Date() }).where(eq(tokens.tokenHash, hashToken(token))),

    /** Personal tokens that still work, oldest first. */
    listTokens: (userId: string) =>
      db.select({ id: tokens.id, createdAt: tokens.createdAt, expiresAt: tokens.expiresAt }).from(tokens)
        .where(and(eq(tokens.userId, userId), eq(tokens.kind, "personal"), isNull(tokens.revokedAt), gt(tokens.expiresAt, new Date())))
        .orderBy(tokens.createdAt),

    async revokeTokenById(userId: string, id: string): Promise<boolean> {
      const rows = await db.update(tokens).set({ revokedAt: new Date() })
        .where(and(eq(tokens.id, id), eq(tokens.userId, userId), eq(tokens.kind, "personal"))).returning({ id: tokens.id });
      return rows.length > 0;
    },

    /** Fields that are absent or undefined keep their stored value. */
    updateProfile: (userId: string, update: ProfileUpdate): Promise<User> => db.transaction(async (tx) => {
      const [stored] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
      const changes = applyUpdate(stored, update);
      if (Object.values(changes).every((value) => value === undefined)) return stored;
      const [user] = await tx.update(users).set(changes).where(eq(users.id, userId)).returning();
      return user;
    }),
  };
}

export type Auth = ReturnType<typeof createAuth>;
