import { TOOLS } from "@/contracts";
import { readJson, toolResponse, withUser } from "@/http/api";
import { services } from "@/server";

export const POST = withUser(async (user, request) => {
  const { data, error } = await readJson(request, TOOLS.preview_order.input);
  return error ?? toolResponse(await services().commerce.preview_order(user.id, data));
});
