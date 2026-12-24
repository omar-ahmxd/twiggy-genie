import type { Metadata } from "next";
import { TrapGallery } from "./gallery";

export const metadata: Metadata = {
  title: "Traps",
  description: "Attacks on Twiggy's ordering rules, run live against the real MCP server.",
};

export default function TrapsPage() {
  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-8">
      <h1 className="title text-3xl sm:text-4xl">Can a bad agent break the rules?</h1>
      <p className="mt-3 max-w-prose text-lg text-steel-600">
        Here the agent is the attacker. It calls the same MCP tools that Claude Desktop would, live, as a new user each
        time. <strong className="text-ink">No AI model runs on this page, so no prompt can be what stops it.</strong> Only
        the server can.
      </p>
      <TrapGallery />
      <section className="mt-10 border-t-4 border-haldi pt-3">
        <h2 className="title text-xl">What the server cannot know</h2>
        <p className="mt-1 max-w-prose text-steel-600">
          An outside agent could preview a cart and order it without asking its user. The server cannot see that
          conversation. It does guarantee the rest: a safe cart, exactly as previewed, sent only to the user’s own address.
        </p>
      </section>
    </div>
  );
}
