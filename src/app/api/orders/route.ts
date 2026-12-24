import { TOOLS } from "@/contracts";
import { readJson, toolResponse, withUser } from "@/http/api";
import { services } from "@/server";

export const GET = withUser(async (user) => Response.json({ orders: await services().commerce.recentOrders(user.id) }));

export const POST = withUser(async (user, request) => {
  const { data, error } = await readJson(request, TOOLS.place_order.input);
  return error ?? toolResponse(await services().commerce.place_order(user.id, data));
});
