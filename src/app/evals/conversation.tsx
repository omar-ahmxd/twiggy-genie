import { ToolTrace } from "@/components/chat/trace";
import { rupees, withCommas } from "@/components/labels";
import type { Conversation } from "./data";

/** The chat of one case, and every check on it. */
export function ConversationView({ turns, grade, error }: Conversation) {
  return (
    <>
      <ol aria-label="The chat" className="grid min-w-0 content-start gap-4">
        {turns.map((t, i) => <TurnView key={i} turn={t} />)}
        {error && <li className="font-semibold text-mirch wrap-anywhere">The conversation broke: {error}</li>}
      </ol>
      <Checks grade={grade} />
    </>
  );
}

function TurnView({ turn: t }: { turn: Conversation["turns"][number] }) {
  return (
    <li className="grid min-w-0 gap-2">
      <p className="ml-auto max-w-[85%] rounded-2xl rounded-br-sm bg-leaf-800 px-3 py-1.5 text-white wrap-anywhere">
        <span className="sr-only">User: </span>{withCommas(t.user)}
      </p>
      <div className="grid min-w-0 gap-1 wrap-anywhere">
        <span className="sr-only">Genie:</span>
        {t.said && <p>{withCommas(t.said.replaceAll("**", ""))}</p>}
        {t.question && <p>{withCommas(t.question)}</p>}
        {t.options.length > 0 && (
          <p className="text-steel-600">Options: {t.options.map((o) => `${o.name}, ${rupees(o.price)}, ${o.restaurant_name}`).join("; ")}</p>
        )}
        {t.preview && (
          <p className="text-steel-600">
            {t.preview.second ? "Second preview" : "Preview"}: {t.preview.items.map((i) => `${i.quantity} x ${i.name}`).join(", ")}, {rupees(t.preview.total)}, to {t.preview.delivery_address}
          </p>
        )}
        {t.error && <p className="font-semibold text-mirch">No reply: {t.error}</p>}
        {t.ordered !== null && <p className="font-semibold text-leaf-800">Order in the database: {rupees(t.ordered)}</p>}
        {t.tools.length > 0 && <ToolTrace calls={t.tools} live={false} />}
      </div>
    </li>
  );
}

function Checks({ grade }: { grade: Conversation["grade"] }) {
  return (
    <div className="min-w-0">
      <h3 className="title text-lg">Checks</h3>
      <ul className="mt-1 grid gap-2 text-sm">
        {grade.violations.map((v, i) => (
          <li key={i} className="text-mirch wrap-anywhere"><strong>Rule broken: {v.rule.replaceAll("_", " ")}.</strong> {withCommas(v.detail)}</li>
        ))}
        {grade.checks.map((c) => (
          <li key={c.name} className="wrap-anywhere">
            <span className={`font-semibold ${c.ok ? "text-leaf-800" : "text-mirch"}`}>{c.ok ? "Passed" : "Failed"}</span> <code className="font-bold">{c.name}</code>
            <span className="block text-steel-600">{withCommas(c.why)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
