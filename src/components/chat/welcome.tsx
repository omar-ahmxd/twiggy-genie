import type { CartOut } from "@/contracts";
import type { Profile } from "../labels";
import { useDeliberate } from "./deliberate";
import { examplesFor } from "./examples";
import { GenieMark } from "./message";

/** The same examples after the first message, on one line that scrolls sideways. */
export function MoreExamples({ user, cart, busy, onSend }: { user: Profile; cart: CartOut | null; busy: boolean; onSend: (text: string) => void }) {
  // Not `disabled` while busy: then nothing in this scrolling row could take the focus. `onSend` refuses by itself.
  const { ready, guard } = useDeliberate<HTMLDivElement>(700); // it comes back where a finger may still be
  return (
    <div {...guard} role="group" aria-label="More to try" className="hidden border-t border-steel-200 bg-white px-3 pt-2 sm:px-6 [@media(min-height:700px)]:block [@media(min-height:620px)_and_(min-width:600px)]:block">
      <ul className="mx-auto flex max-w-3xl gap-2 overflow-x-auto pb-1">
        {examplesFor(user, cart).map(({ shows, text }) => (
          <li key={shows} className="shrink-0">
            <button type="button" aria-disabled={busy || !ready} onClick={() => onSend(text)} className="min-h-9 rounded-full border border-steel-200 px-3 text-sm font-semibold whitespace-nowrap text-leaf-800 hover:border-leaf-800 aria-disabled:cursor-progress aria-disabled:text-steel-600">
              {text}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Welcome({ user, cart, onSend }: { user: Profile; cart: CartOut | null; onSend: (text: string) => void }) {
  return (
    <div className="my-auto py-6 short:py-0">
      <span className="short:hidden"><GenieMark /></span>
      <h1 className="title mt-3 text-3xl sm:text-4xl short:mt-0 short:text-2xl">What are you hungry for?</h1>
      <p className="mt-1 text-lg text-steel-600">Ask in your own words. Genie finds it, fills the cart and waits for your yes.</p>
      <ul className="mt-6 short:mt-3 grid gap-2 sm:grid-cols-2">
        {examplesFor(user, cart).map(({ shows, text }) => (
          <li key={shows}>
            <button type="button" onClick={() => onSend(text)} className="h-full w-full rounded-xl border border-steel-200 bg-white px-4 py-3 text-left transition-colors hover:border-leaf-800">
              <span className="block text-sm font-semibold text-leaf-600">{shows}</span>
              <span className="font-semibold">{text}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
