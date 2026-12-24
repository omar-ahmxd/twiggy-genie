import { TOOLS } from "@/contracts";
import { toolResponse, validate, withUser } from "@/http/api";
import { services } from "@/server";

export const GET = withUser<RouteContext<"/api/restaurants/[id]/menu">>(async (user, _request, context) => {
  const { data, error } = validate({ restaurant_id: (await context.params).id }, TOOLS.get_menu.input);
  return error ?? toolResponse(await services().commerce.get_menu(user.id, data));
});
