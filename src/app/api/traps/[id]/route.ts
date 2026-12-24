import { problem, safely } from "@/http/api";
import { limitByIp } from "@/http/limits";
import { services } from "@/server";
import { runTrap } from "@/traps/run";

/** Runs one trap for real. Public: it uses a throwaway user and calls no AI model. */
export const POST = safely(async (request: Request, context: RouteContext<"/api/traps/[id]">) => {
  const limited = await limitByIp(request, "traps");
  if (limited) return limited;
  const result = await runTrap(services(), (await context.params).id);
  return result ? Response.json(result) : problem(404, "No such trap.");
});
