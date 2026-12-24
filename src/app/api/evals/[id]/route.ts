import { problem } from "@/http/api";
import { allResults, conversationOf } from "@/app/evals/data";

/** The chat and the checks of one case in the published run. Public, like /evals itself. */
export async function GET(_request: Request, { params }: RouteContext<"/api/evals/[id]">) {
  const { id } = await params;
  const result = allResults().find((r) => r.case.id === id);
  return result ? Response.json(conversationOf(result)) : problem(404, "This run has no such case.");
}
