import { canCancel } from "@/core/lifecycle";
import { problem, withUser } from "@/http/api";
import { logError } from "@/http/log";
import { services } from "@/server";

export const maxDuration = 300;
const CLOSE_AFTER_MS = 240_000; // before the platform limit; EventSource then reconnects by itself
const HEARTBEAT_MS = 15_000;
const CANCEL_CHECK_MS = 2_000; // an order can be cancelled from another app, and an open page should show it at once

/** Pushes every status change of one order as server-sent events, until it is delivered or cancelled. */
export const GET = withUser<RouteContext<"/api/orders/[id]/events">>(async (user, request, context) => {
  const { id } = await context.params;
  const track = () => services().commerce.track_order(user.id, { order_id: id });
  if (!(await track()).ok) return problem(404, "No such order.");

  const closeAt = Date.now() + CLOSE_AFTER_MS;
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let last = "";
      try {
        while (!request.signal.aborted && Date.now() < closeAt) {
          const state = await track();
          if (state.status !== last) {
            last = state.status!;
            controller.enqueue(encoder.encode(`event: status\ndata: ${JSON.stringify(state)}\n\n`));
          } else {
            controller.enqueue(encoder.encode(": keep-alive\n\n"));
          }
          if (!state.next_status) break;
          // Wake up for the next change, but often enough to notice a cancellation while one is possible.
          const longest = canCancel(state.status!) ? CANCEL_CHECK_MS : HEARTBEAT_MS;
          const wait = Math.min(Math.max(Date.parse(state.next_status.at) - Date.now(), 0) + 100, longest);
          await new Promise((resolve) => setTimeout(resolve, wait));
        }
      } catch (error) { // the browser went away, or the database failed
        if (!request.signal.aborted) logError("Order events stopped:", error);
      }
      try {
        controller.close(); // so that EventSource reconnects
      } catch {
        // The browser had already closed the stream.
      }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform" } });
});
