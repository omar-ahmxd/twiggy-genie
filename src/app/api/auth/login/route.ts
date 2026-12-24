import { credentialsSchema } from "@/auth/profile";
import { problem, publicUser, readJson, safely, startSession } from "@/http/api";
import { limitLogin } from "@/http/limits";
import { services } from "@/server";

export const POST = safely(async (request: Request) => {
  const { data, error } = await readJson(request, credentialsSchema);
  if (error) return error;
  const limited = await limitLogin(request, data.email);
  if (limited) return limited;
  const user = await services().auth.logIn(data.email, data.password);
  if (!user) return problem(401, "Wrong email or password.");
  await startSession(user.id);
  return Response.json({ user: publicUser(user) });
});
