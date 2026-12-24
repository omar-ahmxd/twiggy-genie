import type { GenieData } from "@/genie/messages";
import { ChevronIcon } from "../icons";
import { withCommas } from "../labels";

type Trace = GenieData["trace"];

const DOING: Record<string, string> = {
  search_restaurants: "Searching restaurants", get_menu: "Reading a menu", add_to_cart: "Updating your cart",
  view_cart: "Checking your cart", preview_order: "Preparing your bill", place_order: "Placing the order",
  track_order: "Checking your order", cancel_order: "Cancelling the order",
};
/* Signed ids are proof of a preview. They are of no use to a reader, so they stay off the screen. */
const HIDDEN = /confirmation|idempotency|token/i;

const inputsOf = (input: unknown) =>
  Object.entries((input ?? {}) as Record<string, unknown>).filter(([, value]) => value !== undefined)
    .map(([key, value]) => [key, HIDDEN.test(key) ? "(hidden)" : typeof value === "string" ? value : JSON.stringify(value)] as const);

export function ToolTrace({ calls, live }: { calls: Trace[]; live: boolean }) {
  const refused = calls.filter((c) => !c.ok).length;
  const total = calls.reduce((sum, c) => sum + c.ms, 0);
  const title = live ? DOING[calls[calls.length - 1].tool] ?? "Working"
    : `${calls.length} tool ${calls.length === 1 ? "call" : "calls"}, ${total} ms`;
  return (
    <details className="group text-sm text-steel-600">
      <summary className="inline-flex min-h-8 list-none items-center gap-1 rounded [&::-webkit-details-marker]:hidden">
        <ChevronIcon className="-rotate-90 transition-transform group-open:rotate-0" />
        <span className="underline decoration-steel-400 decoration-dotted underline-offset-4">{title}</span>
        {refused > 0 && <span className="ml-1 rounded bg-mirch-100 px-1.5 font-semibold text-mirch">{refused} refused by the server</span>}
      </summary>
      <ol className="mt-1 mb-2 divide-y divide-steel-200 rounded-lg border border-steel-200 bg-white">
        {calls.map((call, i) => (
          <li key={i} className="px-3 py-2">
            <div className="flex items-baseline justify-between gap-3">
              <code className="font-bold text-ink">{call.tool}</code>
              <span className="whitespace-nowrap tabular-nums">{call.ms} ms</span>
            </div>
            <dl className="flex flex-wrap gap-x-3 wrap-anywhere">
              {inputsOf(call.input).map(([key, value]) => (
                <div key={key} className="flex gap-1"><dt>{key}:</dt><dd className="text-ink">{value}</dd></div>
              ))}
            </dl>
            <p className={call.ok ? "text-leaf-800" : "font-semibold text-mirch"}>{withCommas(call.summary)}</p>
          </li>
        ))}
      </ol>
    </details>
  );
}
