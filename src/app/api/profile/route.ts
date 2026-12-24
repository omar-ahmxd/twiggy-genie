import { profileUpdateSchema } from "@/auth/profile";
import { publicUser, readJson, withUser } from "@/http/api";
import { services } from "@/server";

export const GET = withUser(async (user) => Response.json({ user: publicUser(user) }));

/** Changes only the fields that are sent. */
export const PUT = withUser(async (user, request) => {
  const { data, error } = await readJson(request, profileUpdateSchema);
  if (error) return error;
  return Response.json({ user: publicUser(await services().auth.updateProfile(user.id, data)) });
});
