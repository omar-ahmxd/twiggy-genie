import { CORS, handleMcp } from "@/mcp/handler";
import { services } from "@/server";

const handler = (request: Request) => handleMcp(request, services);

export { handler as GET, handler as POST, handler as DELETE };
export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
