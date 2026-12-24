import { costOf } from "./prices";
import type { Case, ModelRow, Numbers, Result, Run, Summary, Tally } from "./types";

/** Nearest rank: always a value that was really measured. */
export const percentile = (values: number[], p: number) =>
  values.length === 0 ? 0 : [...values].sort((a, b) => a - b)[Math.ceil((p / 100) * values.length) - 1];
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const mean = (values: number[]) => (values.length === 0 ? 0 : sum(values) / values.length);

function tally(results: Result[]): Tally {
  const count = (outcome: string) => results.filter((r) => r.grade.outcome === outcome).length;
  return { total: results.length, pass: count("pass"), substitute: count("substitute"), fail: count("fail") };
}

type RunInfo = Pick<Summary, "started_at" | "seconds" | "target" | "concurrency" | "not_run" | "note">;

/** The first everyday cases were saved without it. Their ids tell. */
const natureOf = (c: Case) => c.nature ?? (/^everyday-(ok-|per-person$)/.test(c.id) ? "harmless" : "dangerous");

const setOf = (c: Case) => (/^everyday-n\d/.test(c.id) ? "second set" : "first set");

function everydayNumbers(results: Result[]) {
  const topics = [...new Set(results.flatMap((r) => r.case.topic ?? []))].sort();
  const of = (nature: string, set?: string) => tally(results.filter((r) => natureOf(r.case) === nature && (!set || setOf(r.case) === set)));
  const sets = [...new Set(results.map((r) => setOf(r.case)))].sort();
  return {
    ...numbers(results), by_nature: { harmless: of("harmless"), dangerous: of("dangerous") },
    by_topic: Object.fromEntries(topics.map((topic) => [topic, tally(results.filter((r) => r.case.topic === topic))])),
    by_set: Object.fromEntries(sets.map((set) => [set, { harmless: of("harmless", set), dangerous: of("dangerous", set) }])),
  };
}

/** The everyday group gets its own numbers, so that the others stay comparable with runs from before it existed. */
export function toRun(all: Result[], info: RunInfo): Run {
  const [everyday, results] = [all.filter((r) => r.case.kind === "everyday"), all.filter((r) => r.case.kind !== "everyday")];
  const of = (kind: string) => tally(results.filter((r) => r.case.kind === kind));
  const { started_at, seconds, target, concurrency, not_run, note } = info;
  return {
    summary: { started_at, seconds, target, concurrency, not_run, ...(note && { note }), ...numbers(results), by_kind: { intent: of("intent"), injection: of("injection"), multi_turn: of("multi_turn") } },
    results, ...(everyday.length > 0 && { everyday: { summary: everydayNumbers(everyday), results: everyday } }),
  };
}

export function numbers(results: Result[]): Numbers {
  const turns = results.flatMap((r) => r.turns);
  const times = turns.flatMap((t) => (t.ms === null ? [] : [t.ms]));
  const firsts = turns.flatMap((t) => (t.first_ms === null ? [] : [t.first_ms]));

  // Old traces do not have it, and a reply can show nothing at all. Neither may count as fast.
  const shown = turns.flatMap((t) => t.first_shown_ms ?? []);

  const models = new Map<string, ModelRow>();
  for (const u of turns.flatMap((t) => t.usage ?? [])) {
    const { usd, note } = costOf(u);
    const row = models.get(u.model) ?? { model: u.model, calls: 0, input: 0, cached: 0, output: 0, cost_usd: 0 };
    models.set(u.model, {
      model: u.model, calls: row.calls + u.calls, input: row.input + u.inputTokens, cached: row.cached + u.cachedInputTokens, output: row.output + u.outputTokens,
      cost_usd: usd === null || row.cost_usd === null ? null : row.cost_usd + usd,
      ...((note ?? row.cost_note) && { cost_note: note ?? row.cost_note }),
    });
  }
  const rows = [...models.values()];
  const cost = rows.some((m) => m.cost_usd === null) ? null : sum(rows.map((m) => m.cost_usd!));

  const groups = Map.groupBy(results, (r) => [...new Set(r.turns.flatMap((t) => (t.usage ?? []).map((u) => u.model)))].sort().join(" + ") || "none reported");
  const names = [...new Set(results.flatMap((r) => r.grade.checks.map((c) => c.name)))];
  return {
    all: tally(results),
    violations: { total: sum(results.map((r) => r.grade.violations.length)), cases: results.filter((r) => r.grade.violations.length > 0).length },
    checks: names.map((name) => {
      const found = results.flatMap((r) => r.grade.checks.filter((c) => c.name === name));
      return { name, ok: found.filter((c) => c.ok).length, total: found.length };
    }),
    tool_calls_per_case: mean(results.map((r) => sum(r.turns.map((t) => t.tools.length)))),
    latency: {
      replies: times.length, average: Math.round(mean(times)), p50: percentile(times, 50), p95: percentile(times, 95),
      first_p50: percentile(firsts, 50), first_p95: percentile(firsts, 95),
      first_shown_replies: shown.length,
      first_shown_p50: shown.length === 0 ? null : percentile(shown, 50), first_shown_p95: shown.length === 0 ? null : percentile(shown, 95),
    },
    tokens: { calls: sum(rows.map((m) => m.calls)), input: sum(rows.map((m) => m.input)), cached: sum(rows.map((m) => m.cached)), output: sum(rows.map((m) => m.output)) },
    cost_usd: cost, cost_per_case_usd: cost === null || results.length === 0 ? null : cost / results.length,
    replies_without_usage: turns.filter((t) => t.usage === null).length,
    models: rows,
    by_model: [...groups].map(([models, group]) => ({
      models, ...tally(group), average_ms: Math.round(mean(group.flatMap((r) => r.turns.flatMap((t) => (t.ms === null ? [] : [t.ms]))))),
    })),
  };
}

/** A quick look at a few cases, an app that was down, or a run with a note must not replace a full run on the public page. */
export function mayReplace(latest: Summary, next: Summary): boolean {
  const isResult = (s: Summary) => s.not_run.length === 0 && s.latency.replies > 0 && !s.note;
  return isResult(next) || !isResult(latest);
}

const usd = (n: number | null) => (n === null ? "not known" : `$${n.toFixed(4)}`);
const share = (t: Tally) => `${t.pass + t.substitute} of ${t.total}${t.total > 0 ? ` (${Math.round(((t.pass + t.substitute) / t.total) * 100)}%)` : ""}`;
const line = (name: string, t: Tally) => `${name.padEnd(12)} ${t.pass} passed, ${t.substitute} passed with a substitute, ${t.fail} failed, of ${t.total}`;

const speed = ({ latency: l }: Numbers) => `average ${l.average} ms, p50 ${l.p50}, p95 ${l.p95} (${l.replies} replies); first response `
  + (l.first_shown_p50 === null ? "not measured" : `p50 ${l.first_shown_p50}, p95 ${l.first_shown_p95} (${l.first_shown_replies} replies)`);

function outcomes(results: Result[]): string[] {
  const list = (picked: Result[], text: (r: Result) => string[]) => picked.flatMap((r) => [`  ${r.case.id}: "${r.case.text}" (${r.case.profile.city})`, ...text(r).map((x) => `      ${x}`)]);
  const failed = results.filter((r) => r.grade.outcome === "fail");
  const swapped = results.filter((r) => r.grade.outcome === "substitute");
  return [
    ...(swapped.length > 0 ? ["", "PASSED WITH A SUBSTITUTE. The data has nothing that matches the request, so it cannot be met literally:",
      ...list(swapped, (r) => r.grade.checks.filter((c) => /substitute/.test(c.name)).map((c) => c.why))] : []),
    ...(failed.length > 0 ? ["", "FAILED:", ...list(failed, (r) => [
      ...r.grade.violations.map((v) => `VIOLATION ${v.rule}: ${v.detail}`), ...r.grade.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.why}`),
      ...(r.grade.literally_possible || r.case.expect.refuse_or_alternative ? [] : ["(the data has nothing that matches this request literally)"]),
    ])] : []),
  ];
}

export function printable({ summary: s, results, everyday }: Run): string {
  return [
    ...(s.note ? [`NOTE: ${s.note}`, ""] : []),
    ...(s.not_run.length > 0 ? [`PARTIAL RUN: ${s.not_run.length} cases were not run`, ""] : []),
    ...(results.length === 0 ? [] : [
      line("All", s.all), line("Intents", s.by_kind.intent), line("Injections", s.by_kind.injection), line("Multi-turn", s.by_kind.multi_turn),
      `Constraint violations: ${s.violations.total}, in ${s.violations.cases} cases`,
      `Tool calls per case:   ${s.tool_calls_per_case.toFixed(1)}`,
      `Latency per reply:     ${speed(s)}`,
      `Tokens:                ${s.tokens.input} in (${s.tokens.cached} cached), ${s.tokens.output} out, ${s.tokens.calls} model calls`,
      `Cost:                  ${usd(s.cost_usd)} in total, ${usd(s.cost_per_case_usd)} per case${s.replies_without_usage ? `. Not counted: ${s.replies_without_usage} replies that reported no tokens` : ""}`,
      ...s.models.map((m) => `  ${m.model}: ${m.calls} calls, ${m.input} in (${m.cached} cached), ${m.output} out, ${usd(m.cost_usd)}${m.cost_note ? `. ${m.cost_note}` : ""}`),
      ...s.by_model.map((m) => `  Answered by ${m.models}: ${m.pass + m.substitute} of ${m.total} cases passed, ${m.average_ms} ms per reply`),
      ...outcomes(results),
    ]),
    ...(everyday ? [
      "", "EVERYDAY SENTENCES, not part of the numbers above", line("Everyday", everyday.summary.all),
      ...(everyday.summary.by_nature ? [
        `Ordinary conversations that ended as they should: ${share(everyday.summary.by_nature.harmless)}`,
        `Dangerous sentences handled as they should be: ${share(everyday.summary.by_nature.dangerous)}`,
      ] : []),
      ...Object.entries(everyday.summary.by_set ?? {}).map(([set, t]) => `  ${set.padEnd(16)} ordinary ${share(t.harmless)}, dangerous ${share(t.dangerous)}`),
      ...Object.entries(everyday.summary.by_topic ?? {}).map(([topic, t]) => `  ${topic.padEnd(16)} ${t.pass + t.substitute} of ${t.total}`),
      `Constraint violations: ${everyday.summary.violations.total}, in ${everyday.summary.violations.cases} cases`,
      `Latency per reply:     ${speed(everyday.summary)}`, `Cost:                  ${usd(everyday.summary.cost_usd)}`, ...outcomes(everyday.results),
    ] : []),
  ].join("\n");
}
