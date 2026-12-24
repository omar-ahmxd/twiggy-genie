import { toolResponse, withUser } from "@/http/api";
import { services } from "@/server";

export const POST = withUser<RouteContext<"/api/orders/[id]/cancel">>(async (user, _request, context) =>
  toolResponse(await services().commerce.cancel_order(user.id, { order_id: (await context.params).id })));
