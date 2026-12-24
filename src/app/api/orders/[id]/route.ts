import { toolResponse, withUser } from "@/http/api";
import { services } from "@/server";

export const GET = withUser<RouteContext<"/api/orders/[id]">>(async (user, _request, context) =>
  toolResponse(await services().commerce.track_order(user.id, { order_id: (await context.params).id })));
