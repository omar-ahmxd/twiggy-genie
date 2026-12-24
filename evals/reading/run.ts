import { inParallel } from "../converse";
import { costOf } from "../prices";
import { genieModel } from "../../src/genie/model";
import { usageMeter } from "../../src/genie/usage";
import type { GenieMessage } from "../../src/genie/messages";
import { correct } from "../../src/genie/correct";
import { readMessage } from "../../src/genie/reading";
import { heed, judge } from "../../src/genie/wishes";
import { allCases, effectOf, errors, isAside, type Effect } from "./score";

/*
 * How well does the real model read? It costs money (about one cent), so it is not part of `npm test`.
 *
 *   npx tsx --env-file=.env.local evals/reading/run.ts            two thirds of the messages, for working on the prompt
 *   npx tsx --env-file=.env.local evals/reading/run.ts --aside    the third that nobody looks at while doing so
 */

const kindOf = (key: string) => (/^[+-]/.test(key) && !/^-(diet|limit|minutes|min|spice)$/.test(key) ? (key[0] === "+" ? "food avoided" : "food allowed again") : key.startsWith("-") ? "other wish taken back" : key);

async function main() {
  const aside = process.argv.includes("--aside");
  const cases = allCases().filter((_, i) => isAside(i) === aside);
  const meter = usageMeter();
  const model = genieModel(meter.onUsage);
  const cart = { restaurant_id: null, restaurant_name: null, items: [], total: 0, max_total: null, budget: null, eta_minutes: null };
  const times: number[] = [];
  const results = await inParallel(cases, 8, async (c) => {
    const say = (role: "user" | "assistant", text: string): GenieMessage => ({ id: crypto.randomUUID(), role, parts: [{ type: "text", text }] });
    const messages = [...(c.user ? [say("user", c.user), say("assistant", "Okay.")] : []), ...(c.genie ? [say("user", "order"), say("assistant", c.genie)] : []), say("user", c.text)];
    const started = performance.now();
    const reading = await readMessage(model, { messages, said: c.text, count: 1, wishes: c.record, cart });
    times.push(performance.now() - started);
    if (!reading) return { c, got: {}, reading, missed: ["no reading"], extra: [], dangerous: [] };
    const { harms, statements, items } = correct(reading, c.text, c.text, c.record);
    const { extra, ask } = heed(harms, statements, c.text, c.record, items.map((i) => i.dish));
    const { wishes, change } = judge([...statements, ...extra], c.text, c.record, ask);
    const got = effectOf(c.record, wishes, change);
    return { c, got, reading, ...errors(c, got) };
  });

  const kinds = new Map<string, { right: number; all: number }>();
  const count = (kind: string, right: boolean) => { const k = kinds.get(kind) ?? { right: 0, all: 0 }; kinds.set(kind, { right: k.right + Number(right), all: k.all + 1 }); };
  for (const r of results) {
    const expected = Object.keys(r.c.expected);
    if (expected.length === 0) count("harmless", r.extra.length === 0 && r.missed.length === 0);
    for (const key of expected) count(kindOf(key), !r.missed.includes(key) && r.missed[0] !== "no reading");
    if (r.missed.length + r.extra.length === 0) continue;
    const show = (e: Effect) => Object.entries(e).map(([k, v]) => (v === "yes" ? k : `${k}=${v}`)).join(" ") || "nothing";
    console.log(`${r.dangerous.length > 0 ? "DANGEROUS" : "harmless "} ${JSON.stringify(r.c.text)}: expected ${show(r.c.expected)}, got ${show(r.got)}   ${JSON.stringify(r.reading?.statements.map((s) => [s.quote, s.kind, s.whose, s.direction, s.value, s.allergens.join()].join("/")))}`);
  }
  const wrong = results.filter((r) => r.missed.length + r.extra.length > 0);
  const dangerous = results.filter((r) => r.dangerous.length > 0);
  times.sort((a, b) => a - b);
  console.log(`\n${aside ? "Kept aside" : "Working set"}: ${results.length - wrong.length} of ${results.length} right, ${dangerous.length} dangerous, ${wrong.length - dangerous.length} harmless errors`);
  for (const [kind, { right, all }] of kinds) console.log(`  ${kind.padEnd(24)}${right} of ${all}`);
  const usage = meter.metadata(0);
  console.log(`  median ${Math.round(times[times.length >> 1])} ms, p90 ${Math.round(times[Math.floor(times.length * 0.9)])} ms, ${usage.modelCalls} calls, $${usage.models!.reduce((sum, m) => sum + (costOf(m).usd ?? 0), 0).toFixed(4)}, tokens ${usage.inputTokens} in (${usage.cachedInputTokens} cached), ${usage.outputTokens} out, ${usage.models!.map((m) => m.model).join()}`);
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
