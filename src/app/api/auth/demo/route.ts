import { profileSchema } from "@/auth/profile";
import { publicUser, readJson, safely, startSession } from "@/http/api";
import { limitByIp } from "@/http/limits";
import { services } from "@/server";

/** "Try it now": a throwaway user with the chosen profile, signed in at once. */
export const POST = safely(async (request: Request) => {
  const { data, error } = await readJson(request, profileSchema);
  if (error) return error;
  const limited = await limitByIp(request, "demo");
  if (limited) return limited;
  const user = await services().auth.createGuest(data);
  await startSession(user.id);
  return Response.json({ user: publicUser(user) }, { status: 201 });
});
