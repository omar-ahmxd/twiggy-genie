import { profileSchema } from "@/auth/profile";
import { readJson, safely } from "@/http/api";
import { limitByIp } from "@/http/limits";
import { services } from "@/server";

export const POST = safely(async (request: Request) => {
  const { data, error } = await readJson(request, profileSchema);
  if (error) return error;
  const limited = await limitByIp(request, "evalToken");
  if (limited) return limited;
  const { token } = await services().auth.createEvalUser(data);
  return Response.json({ token });
});
