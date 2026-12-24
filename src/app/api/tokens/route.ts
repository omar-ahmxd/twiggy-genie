import { withUser } from "@/http/api";
import { services } from "@/server";

/** The user's own tokens. Browser sessions are not included. */
export const GET = withUser(async (user) => {
  const tokens = await services().auth.listTokens(user.id);
  return Response.json({
    tokens: tokens.map((t) => ({ id: t.id, created_at: t.createdAt.toISOString(), expires_at: t.expiresAt.toISOString() })),
  });
});

/** The token is shown once. Only its hash is stored. */
export const POST = withUser(async (user) => {
  const { id, token, expiresAt } = await services().auth.issueToken(user.id);
  return Response.json({ id, token, expires_at: expiresAt.toISOString() }, { status: 201 });
});
