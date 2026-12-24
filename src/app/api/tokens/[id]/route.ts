import { z } from "zod";
import { problem, withUser } from "@/http/api";
import { services } from "@/server";

export const DELETE = withUser<RouteContext<"/api/tokens/[id]">>(async (user, _request, context) => {
  const { id } = await context.params;
  const revoked = z.uuid().safeParse(id).success && (await services().auth.revokeTokenById(user.id, id));
  return revoked ? new Response(null, { status: 204 }) : problem(404, "No such token.");
});
