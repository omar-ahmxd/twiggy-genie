import { signupSchema } from "@/auth/profile";
import { problem, publicUser, readJson, safely, startSession } from "@/http/api";
import { limitByIp } from "@/http/limits";
import { services } from "@/server";

export const POST = safely(async (request: Request) => {
  const { data, error } = await readJson(request, signupSchema);
  if (error) return error;
  const limited = await limitByIp(request, "signup");
  if (limited) return limited;
  const user = await services().auth.signUp(data.email, data.password, data.profile);
  if (!user) return problem(409, "An account with this email already exists.");
  await startSession(user.id);
  return Response.json({ user: publicUser(user) }, { status: 201 });
});
