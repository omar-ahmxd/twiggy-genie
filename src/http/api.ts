import { cookies } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import type { z } from "zod";
import type { User } from "../core/types";
import { services } from "../server";
import { bearerToken } from "./bearer";
import { logError } from "./log";

const SESSION_COOKIE = "twiggy_session";

export const problem = (status: number, error: string, details?: unknown) =>
  Response.json({ error, ...(details !== undefined && { details }) }, { status });

export async function sessionToken(): Promise<string | null> {
  return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
}

export async function startSession(userId: string) {
  const { token, expiresAt } = await services().auth.issueSession(userId);
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", expires: expiresAt,
  });
}

export async function endSession() {
  const token = await sessionToken();
  if (token) await services().auth.revokeToken(token);
  (await cookies()).delete(SESSION_COOKIE);
}

/** Bearer token for API clients, session cookie for the browser. */
export async function currentUser(request?: Request): Promise<User | null> {
  const token = (request && bearerToken(request)) ?? (await sessionToken());
  return token ? services().auth.userFromToken(token) : null;
}

/** Logs an unexpected error without its data, and answers without its details, which can hold SQL. */
export function safely<Args extends unknown[]>(handler: (...args: Args) => Promise<Response>) {
  return async (...args: Args): Promise<Response> => {
    try {
      return await handler(...args);
    } catch (error) {
      unstable_rethrow(error); // Next.js uses thrown errors for its own control flow
      logError("Request failed:", error);
      return problem(500, "Something went wrong on the server. Please try again.");
    }
  };
}

/** Wraps a handler that needs a signed-in user. */
export function withUser<Context>(handler: (user: User, request: Request, context: Context) => Promise<Response>) {
  return safely(async (request: Request, context: Context) => {
    const user = await currentUser(request);
    return user ? handler(user, request, context) : problem(401, "Sign in or send a bearer token.");
  });
}

export async function readJson<S extends z.ZodType>(
  request: Request, schema: S,
): Promise<{ data: z.output<S>; error?: never } | { data?: never; error: Response }> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return { error: problem(400, "The body must be JSON.") };
  }
  return validate(body, schema);
}

export function validate<S extends z.ZodType>(value: unknown, schema: S) {
  const parsed = schema.safeParse(value);
  if (parsed.success) return { data: parsed.data as z.output<S> };
  return {
    error: problem(400, "Invalid input.", parsed.error.issues.map((i) => ({
      field: i.code === "unrecognized_keys" ? i.keys.join(", ") : i.path.join("."), message: i.message,
    }))),
  };
}

/** Tool refusals keep their body and use a matching HTTP status. */
export function toolResponse(result: { ok: boolean; reason?: string }) {
  if (result.ok) return Response.json(result);
  return Response.json(result, { status: /not_found$/.test(result.reason ?? "") ? 404 : 409 });
}

export function publicUser(user: User) {
  const { id, email, diet, allergens, budget, city, address, lat, lng } = user;
  return { id, email, diet, allergens, budget, city, address, lat, lng };
}
