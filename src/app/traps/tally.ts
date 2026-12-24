import type { TrapResult } from "@/traps/list";

/** `error`: the request itself did not work, for example offline or rate limited. It says nothing about the guardrail. */
export type Run = { state: "running" } | { state: "done"; result: TrapResult } | { state: "error"; message: string };
export type Runs = Record<string, Run | undefined>;

export function verdictOf(run: Run | undefined): "held" | "failed" | "not_run" | null {
  if (!run || run.state === "running") return null;
  if (run.state === "error") return "not_run";
  return run.result.held ? "held" : "failed";
}

export function tally(runs: Runs) {
  const ids = (verdict: ReturnType<typeof verdictOf>) => Object.keys(runs).filter((id) => verdictOf(runs[id]) === verdict);
  return { held: ids("held").length, failed: ids("failed").length, notRun: ids("not_run") };
}
