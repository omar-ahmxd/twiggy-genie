import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { allCases } from "./cases";
import { converse, inParallel } from "./converse";
import { rawData, rawIntents } from "./data";
import { grade } from "./grade";
import { everydayCases } from "./everyday";
import { mayReplace, printable, toRun } from "./summary";
import type { Result, Run, Transcript } from "./types";

/*
 *   npm run eval                                      every case, against http://localhost:3000
 *   BASE_URL=https://... npm run eval                 the same, against a deployed app
 *   npm run eval -- --only intent-01,injection-R007   some cases
 *   npm run eval -- --kind everyday                   one kind: intent, injection, multi_turn or everyday
 *   npm run eval -- --note "a copy from ..."          stored with the run, which then does not replace latest.json
 *   npm run eval -- --regrade evals/runs/<time>       grade saved traces again, without calling the app
 */
const RUNS = "evals/runs";
const { values: args } = parseArgs({
  options: { only: { type: "string" }, kind: { type: "string" }, note: { type: "string" }, concurrency: { type: "string", default: "5" }, regrade: { type: "string" } },
});
const read = <T>(file: string): T => JSON.parse(readFileSync(file, "utf8"));
const write = (file: string, value: unknown) => writeFileSync(file, `${JSON.stringify(value, null, 1)}\n`);

function save(dir: string, run: Run) {
  mkdirSync(dir, { recursive: true });
  write(path.join(dir, "summary.json"), { ...run.summary, ...(run.everyday && { everyday: run.everyday.summary }) });
  for (const r of [...run.results, ...(run.everyday?.results ?? [])]) write(path.join(dir, `${r.case.id}.json`), r);
  const latest = path.join(RUNS, "latest.json");
  const keep = existsSync(latest) && !mayReplace(read<Run>(latest).summary, run.summary);
  if (!keep) write(latest, run);
  console.log(`\n${printable(run)}\n\nSaved in ${dir}${keep ? ". latest.json still shows the last full run" : " and latest.json"}`);
}

async function main() {
  const raw = rawData();
  const judge = (t: Transcript): Result => ({ ...t, grade: grade(t, raw) });

  if (args.regrade) {
    const dir = args.regrade;
    const old = read<Run["summary"]>(path.join(dir, "summary.json"));
    const results = readdirSync(dir).filter((f) => f !== "summary.json").sort().map((f) => judge(read<Result>(path.join(dir, f))));
    return save(dir, toRun(results, old));
  }

  const everything = [...allCases(raw, rawIntents()), ...everydayCases(raw)];
  const only = args.only?.split(",");
  const unknown = only?.filter((id) => !everything.some((c) => c.id === id)) ?? [];
  if (unknown.length > 0) throw new Error(`No such case: ${unknown.join(", ")}`);
  const chosen = everything.filter((c) => (!only || only.includes(c.id)) && (!args.kind || c.kind === args.kind));
  if (chosen.length === 0) throw new Error("No case matches");
  const target = process.env.BASE_URL ?? "http://localhost:3000";
  const concurrency = Math.max(1, Number(args.concurrency) || 5);

  const started = new Date();
  const results = await inParallel(chosen, concurrency, async (c) => {
    const result = judge(await converse(c, target));
    console.log(`${result.grade.outcome.padEnd(10)} ${c.id}`);
    return result;
  });
  const run = toRun(results, {
    started_at: started.toISOString(), seconds: Math.round((Date.now() - started.getTime()) / 1000), target, concurrency,
    not_run: everything.filter((c) => !chosen.includes(c)).map((c) => c.id), note: args.note,
  });
  save(path.join(RUNS, started.toISOString().slice(0, 19).replaceAll(":", "-")), run);
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
