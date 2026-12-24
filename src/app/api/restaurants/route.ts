import { TOOLS } from "@/contracts";
import { toolResponse, validate, withUser } from "@/http/api";
import { services } from "@/server";

const NUMBERS = new Set(["min_price", "max_price", "min_rating", "max_eta_minutes", "min_spice", "max_spice", "limit"]);

/** Same filters as the MCP tool, for example ?cuisine=Chinese&max_price=300 */
export const GET = withUser(async (user, request) => {
  const filters = [...new URL(request.url).searchParams].map(([key, value]) => {
    if (NUMBERS.has(key) && value.trim() !== "") return [key, Number(value)];
    if (key === "veg_only" && (value === "true" || value === "false")) return [key, value === "true"];
    return [key, value];
  });
  const { data, error } = validate(Object.fromEntries(filters), TOOLS.search_restaurants.input);
  return error ?? toolResponse(await services().commerce.search_restaurants(user.id, data));
});
