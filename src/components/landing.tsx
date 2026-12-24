import Link from "next/link";
import { DemoProfiles } from "./demo-profiles";

const PROMISES = [
  ["Your allergies are locked in", "The server checks every dish against your profile. No chat message can switch that off."],
  ["Nothing is ordered without a yes", "You see the dishes, address and total first. Above ₹2,000 or your budget, Genie asks twice."],
  ["Works from other AI apps too", "The same tools and rules are open to Claude Desktop, Cursor or any MCP client."],
];

export function Landing() {
  return (
    <>
      <section className="on-dark relative isolate overflow-hidden bg-leaf-950 text-white">
        <div aria-hidden className="jaali absolute inset-0 -z-10 opacity-15" />
        <div className="mx-auto grid max-w-6xl items-center gap-8 px-4 py-10 lg:grid-cols-[1.1fr_1fr] lg:gap-14 lg:py-20">
          <div>
            <h1 className="title text-4xl leading-none! font-extrabold sm:text-6xl">
              Say what you’re craving. <span className="text-haldi">Genie orders it safely.</span>
            </h1>
            <p className="mt-4 max-w-xl text-lg text-leaf-100">
              A food-ordering chat for Bengaluru, Mumbai, Delhi, Hyderabad, Chennai and Pune. It knows your diet,
              allergies and budget. Type or talk, in English or Hinglish.
            </p>
          </div>
          <div>
            <h2 className="title mb-1 text-2xl">Try it now</h2>
            <p className="mb-4 text-leaf-100">Pick who you are. No account needed.</p>
            <DemoProfiles />
            <p className="mt-4 text-leaf-100">
              Prefer your own account?{" "}
              <Link href="/signup" className="font-semibold text-haldi underline">Sign up</Link> or{" "}
              <Link href="/login" className="font-semibold text-haldi underline">log in</Link>.
            </p>
          </div>
        </div>
      </section>
      <section aria-label="How Genie keeps you safe" className="mx-auto grid max-w-6xl gap-8 px-4 py-10 md:grid-cols-3 lg:py-14">
        {PROMISES.map(([title, text]) => (
          <div key={title} className="border-t-4 border-haldi pt-3">
            <h2 className="title text-xl">{title}</h2>
            <p className="mt-1 text-steel-600">{text}</p>
          </div>
        ))}
      </section>
    </>
  );
}
