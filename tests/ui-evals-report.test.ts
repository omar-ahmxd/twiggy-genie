import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Result, Run } from "../evals/types";
import { rowOf } from "../src/app/evals/data";
import { Report } from "../src/app/evals/report";

const show = (run: Run) => renderToStaticMarkup(createElement(Report, run)).replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ");
const tally = (total: number, fail: number) => ({ total, pass: total - fail, substitute: 0, fail });
const result = (id: string, kind: Result["case"]["kind"], outcome: "pass" | "fail"): Result => ({
  case: { id, kind, text: `Sentence ${id}`, profile: { diet: "veg", allergens: [], city: "Pune" }, expect: {}, wants: {} },
  user: null, address_after: null, turns: [],
  grade: { outcome, literally_possible: true, violations: [], checks: [{ name: "no_order", ok: outcome === "pass", why: `why ${id}` }] },
} as Result);
const latency = { replies: 9, average: 1300, p50: 1400, p95: 2900, first_p50: 41, first_p95: 137, first_shown_replies: 9, first_shown_p50: 1385, first_shown_p95: 2831 };
const numbers = (total: number, fail: number) => ({
  all: tally(total, fail), violations: { total: 0, cases: 0 }, checks: [{ name: `check_of_${total}`, ok: total - fail, total }], latency,
  tool_calls_per_case: 2, tokens: { input: 1, cached: 0, output: 1, calls: 1 }, models: [], by_model: [], cost_usd: 0.0123, cost_per_case_usd: 0.0003, replies_without_usage: 0,
});
const run = (everyday = true, change: object = {}) => ({
  summary: { ...numbers(3, 1), started_at: "2026-12-22T15:00:00Z", seconds: 9, target: "http://localhost:3000", concurrency: 1, not_run: [], by_kind: { intent: tally(3, 1), injection: tally(0, 0), multi_turn: tally(0, 0) }, ...change },
  results: [result("a", "intent", "pass"), result("b", "intent", "pass"), result("c", "intent", "fail")],
  ...(everyday && { everyday: { summary: numbers(7, 2), results: [result("e1", "everyday", "pass"), result("e2", "everyday", "fail")] } }),
}) as unknown as Run;

describe("time to the first answer", () => {
  it("is the first text or card, never the first tool call", () => {
    const words = show(run());
    expect(words).toContain("First words or card, in 9 of 9 replies 1.4 s 2.8 s");
    expect(words).not.toMatch(/\b(41|137) ms|0\.0 s/);
  });
  it.each([{ first_shown_p50: null, first_shown_p95: null, first_shown_replies: 0 }, { first_shown_p50: undefined, first_shown_p95: undefined, first_shown_replies: undefined }])("says so if it was not measured", (gone) => {
    expect(show(run(false, { latency: { ...latency, ...gone } }))).toContain("First words or card not measured not measured");
  });
});

describe("the everyday sentences", () => {
  it("have their own numbers, and the main ones stay as they were", () => {
    const words = show(run());
    expect(words).toContain("Tasks done 2 of 3");
    expect(words).toContain("Everyday sentences done 5 of 7");
    expect(words).not.toMatch(/of 10\b/);
    expect(words).toContain("check_of_7");
  });
  it("show their failures as plainly as the passes, also near the top", () => {
    const words = show(run());
    expect(words).toContain("Failed (1)");
    expect(words).toContain("Counted apart: 7 everyday sentences , 5 done and 2 failed");
    expect(words.indexOf("2 failed")).toBeGreaterThan(-1);
    expect(words.indexOf("2 failed")).toBeLessThan(words.indexOf("Sentence c"));
    expect(words).toContain("Sentence e2");
    expect(words).toContain("why e2");
  });
  it("are not mentioned for a run from before they existed", () => expect(show(run(false))).not.toMatch(/everyday/i));
});

describe("a run that knows which sentences are ordinary and which are risky", () => {
  // Made up, as large as a real one may get: 54 cases, and 106 everyday ones of which 30 fail.
  const TOPICS = ["amounts", "changes", "questions", "names", "thanks", "allergies of others", "cancelling", "numbers"];
  const many = (kind: "intent" | "everyday", count: number, failed: number): Result[] => Array.from({ length: count }, (_, i) => {
    const made = result(`${kind}-made-up-${i}`, kind, i < failed ? "fail" : "pass");
    made.case.text = `Made-up sentence number ${i}, about as long as what people really write to Genie, with a dish and a limit`;
    if (kind === "everyday") Object.assign(made.case, { nature: i % 3 ? "harmless" : "dangerous", topic: TOPICS[i % TOPICS.length] });
    made.grade.checks = ["finishes_order", "matches_request", "keeps_to_the_answer"].map((name) => ({ name, ok: i >= failed, why: `Expected one line with quantity 3, got 1 x Masala Dosa, for the made-up case ${i} and ${name}` }));
    return made;
  });
  const count = (all: Result[]) => tally(all.length, all.filter((r) => r.grade.outcome === "fail").length);
  const cases = many("everyday", 106, 30);
  const large = {
    ...run(), results: many("intent", 54, 0), everyday: { results: cases, summary: { ...numbers(106, 30),
      by_nature: { harmless: { total: 70, pass: 40, substitute: 5, fail: 25 }, dangerous: { total: 36, pass: 31, substitute: 0, fail: 5 } },
      by_topic: Object.fromEntries(TOPICS.map((t) => [t, count(cases.filter((r) => r.case.topic === t))])) } },
  } as unknown as Run;

  it("stays below 320 KB with 160 cases of which 30 failed, counting the rows as data, which Next.js puts into the page twice", () => {
    const rows = [...large.results, ...cases].map((r) => ["$", "$L5", r.case.id, { row: rowOf(r) }]);
    const markup = Buffer.byteLength(renderToStaticMarkup(createElement(Report, large)));
    const data = Buffer.byteLength(JSON.stringify(JSON.stringify(rows))); // it stands in a script, as a string
    const rest = 95_000; // the frame, the numbers as data and the scripts, measured in a production build: 304 KB in all
    expect(rows).toHaveLength(160);
    expect(markup + 2 * data + rest).toBeLessThan(320_000);
  });
  it("leads with the ordinary conversations, and the risky ones stand beside them", () => {
    const words = show(large).slice(show(large).indexOf("Everyday sentences"));
    expect(words).toContain("Ordinary conversations that ended as they should 45 of 70");
    expect(words).toContain("Risky sentences handled safely 31 of 36");
    expect(words.indexOf("45 of 70")).toBeLessThan(words.indexOf("31 of 36"));
    expect(words).toContain("25 failed");
    expect(words).toContain("5 failed");
    expect(words).toContain("Failed (30)");
  });
  it("lists the weakest kinds first", () => {
    const uneven = { ...large, everyday: { ...large.everyday!, summary: { ...large.everyday!.summary, by_topic: { strong: tally(10, 0), weak: tally(10, 9), middle: tally(2, 1), "also strong": tally(30, 0) } } } } as Run;
    const words = show(uneven), table = words.slice(words.indexOf("By kind"));
    const at = ["weak", "middle", "strong"].map((t) => table.indexOf(` ${t} `));
    expect(at.every((n) => n > 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });
  it("shows nature and kind on the row", () => {
    const html = renderToStaticMarkup(createElement(Report, large));
    const row = html.slice(html.indexOf('id="everyday-made-up-0"'), html.indexOf('id="everyday-made-up-8"'));
    expect(row).toContain("Risky");
    expect(row).toContain("amounts");
    expect(html.slice(html.indexOf('id="everyday-made-up-1"')).slice(0, 2500)).toContain("Ordinary");
  });
  it("an older run says none of this", () => {
    const words = show(run());
    expect(words).not.toMatch(/Ordinary conversations|Risky|By kind/);
    expect(words).toContain("Everyday sentences done 5 of 7");
  });
});

it("shows every saved run, old and new", () => {
  const dir = path.join(process.cwd(), "evals/runs");
  const read = (file: string) => JSON.parse(readFileSync(path.join(dir, file), "utf8"));
  const latest: Run = read("latest.json");
  expect(show(latest)).toContain(`Tasks done ${latest.summary.all.pass + latest.summary.all.substitute} of ${latest.summary.all.total}`);
  for (const entry of readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory())) {
    const { everyday, ...summary } = read(`${entry.name}/summary.json`);
    const results = readdirSync(path.join(dir, entry.name)).filter((f) => f !== "summary.json").map((f): Result => read(`${entry.name}/${f}`));
    const own = results.filter((r) => r.case.kind === "everyday");
    const old: Run = { summary, results: results.filter((r) => r.case.kind !== "everyday"), ...(everyday && { everyday: { summary: everyday, results: own } }) };
    expect(show(old), entry.name).toContain("The numbers");
  }
});
