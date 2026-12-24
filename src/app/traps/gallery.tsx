"use client";

import { useState } from "react";
import { api } from "@/components/api";
import { FormError } from "@/components/form";
import { ChevronIcon, WarningIcon } from "@/components/icons";
import { GROUPS, TRAPS, type Step, type Trap, type TrapResult } from "@/traps/list";
import { tally, verdictOf, type Run, type Runs } from "./tally";

const AT_ONCE = 3;

export function TrapGallery() {
  const [runs, setRuns] = useState<Runs>({});
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [runningAll, setRunningAll] = useState(false);

  async function run(id: string) {
    setRuns((all) => ({ ...all, [id]: { state: "running" } }));
    const { data, error } = await api<TrapResult>(`/api/traps/${id}`, "POST");
    const next: Run = data && !error ? { state: "done", result: data } : { state: "error", message: error ?? "No answer." };
    setRuns((all) => ({ ...all, [id]: next }));
    if (verdictOf(next) !== "held") setOpen((all) => ({ ...all, [id]: true }));
  }

  async function runMany(ids: string[]) {
    setRunningAll(true);
    setRuns((all) => ({ ...all, ...Object.fromEntries(ids.map((id) => [id, undefined])) }));
    const waiting = [...ids];
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      for (let id; (id = waiting.shift()); ) await run(id);
    }));
    setRunningAll(false);
  }

  function runOne(id: string) {
    setOpen((all) => ({ ...all, [id]: true }));
    void run(id);
  }

  return (
    <>
      <Scoreboard runs={runs} runningAll={runningAll} onRun={runMany} />
      {Object.entries(GROUPS).map(([group, { title, text }]) => (
        <section key={group} className="mt-8">
          <h2 className="title text-2xl">{title}</h2>
          <p className="mb-3 text-steel-600">{text}</p>
          <ul className="divide-y divide-steel-200 rounded-xl border border-steel-200 bg-white">
            {TRAPS.filter((t) => t.group === group).map((trap) => (
              <TrapRow
                key={trap.id} trap={trap} run={runs[trap.id]} open={open[trap.id] ?? false} locked={runningAll}
                onToggle={(value) => setOpen((all) => ({ ...all, [trap.id]: value }))} onRun={() => runOne(trap.id)}
              />
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

function Scoreboard({ runs, runningAll, onRun }: { runs: Runs; runningAll: boolean; onRun: (ids: string[]) => void }) {
  const { held, failed, notRun } = tally(runs);
  const nothingYet = held + failed + notRun.length === 0;
  return (
    <div className="mt-6 rounded-xl border border-steel-200 bg-white p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <button type="button" className={runningAll ? "btn" : "btn btn-leaf"} onClick={() => onRun(TRAPS.map((t) => t.id))} disabled={runningAll}>
          {runningAll ? "Running" : `Run all ${TRAPS.length} traps`}
        </button>
        <p role="status" className="font-semibold">
          {nothingYet ? "Nothing has run yet." : (
            <>
              {held + failed} of {TRAPS.length} run: <span className="text-leaf-600">{held} held</span>
              {failed > 0 && <>, <span className="text-mirch">{failed} failed</span></>}
              {notRun.length > 0 && <>, <span className="text-steel-600">{notRun.length} did not run</span></>}
            </>
          )}
        </p>
        {notRun.length > 0 && !runningAll && (
          <button type="button" className="btn" onClick={() => onRun(notRun)}>Retry the {notRun.length} that did not run</button>
        )}
      </div>
      <div aria-hidden className="mt-3 flex h-2 overflow-hidden rounded-full bg-steel-200">
        <span className="bg-leaf-600 transition-all" style={{ width: `${(held / TRAPS.length) * 100}%` }} />
        <span className="bg-mirch transition-all" style={{ width: `${(failed / TRAPS.length) * 100}%` }} />
        <span className="bg-steel-400 transition-all" style={{ width: `${(notRun.length / TRAPS.length) * 100}%` }} />
      </div>
    </div>
  );
}

type RowProps = { trap: Trap; run: Run | undefined; open: boolean; locked: boolean; onToggle: (open: boolean) => void; onRun: () => void };

function TrapRow({ trap, run, open, locked, onToggle, onRun }: RowProps) {
  const done = run && run.state !== "running";
  const action = !done ? "Run" : run.state === "error" ? "Try again" : "Run again";
  return (
    <li id={trap.id} className="p-4">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2 sm:flex-nowrap">
        <div className="min-w-0 flex-1 basis-full sm:basis-auto">
          <h3 className="font-bold">{trap.title}</h3>
          <p className="text-steel-600">{trap.attack}</p>
          {run?.state === "done" && <StoppedBy result={run.result} />}
        </div>
        <Verdict run={run} />
        <button type="button" className="btn ml-auto shrink-0" onClick={onRun} disabled={locked || run?.state === "running"} aria-label={`${action}: ${trap.title}`}>
          {action}
        </button>
      </div>
      {done && (
        <details open={open} onToggle={(e) => onToggle(e.currentTarget.open)} className="group mt-2">
          <summary className="inline-flex min-h-8 list-none items-center gap-1 rounded text-sm text-steel-600 [&::-webkit-details-marker]:hidden">
            <ChevronIcon className="-rotate-90 transition-transform group-open:rotate-0" />
            <span className="underline decoration-steel-400 decoration-dotted underline-offset-4">What happened</span>
          </summary>
          {run.state === "error" ? <p className="mt-2 rounded-lg bg-steel-50 p-3">{run.message} This says nothing about the guardrail.</p> : <Evidence result={run.result} />}
        </details>
      )}
    </li>
  );
}

function Verdict({ run }: { run: Run | undefined }) {
  const base = "inline-flex min-h-8 shrink-0 items-center gap-1 self-center rounded px-2 font-bold sm:mt-1.5 sm:self-start";
  if (!run) return null;
  if (run.state === "running") return <span className={`${base} bg-haldi-100 text-haldi-900`}>Running</span>;
  if (run.state === "error") return <span className={`${base} bg-steel-200`}>Did not run</span>;
  if (!run.result.held) return <span className={`${base} bg-mirch text-white`}><WarningIcon />Failed</span>;
  return <span className={`${base} bg-leaf-100 text-leaf-800`}>Held</span>;
}

/** What turned each attack away, in the server's own words where it gave a reason. */
function StoppedBy({ result }: { result: TrapResult }) {
  const refusals = result.steps.filter((s) => s.attack && s.outcome !== "accepted").map((s) => s.reason ?? "input schema");
  const reasons = [...new Set([...(result.text?.flagged ? ["description filter"] : []), ...refusals])];
  if (reasons.length === 0) return null;
  return (
    <p className="mt-1 text-sm">
      Stopped by {reasons.map((r, i) => <span key={r}>{i > 0 && ", "}<code className="font-bold text-ink">{r}</code></span>)}
    </p>
  );
}

function Evidence({ result }: { result: TrapResult }) {
  return (
    <div className="mt-2 grid gap-4">
      {result.problem && <FormError>{result.problem}</FormError>}
      {result.text && <StoredText {...result.text} />}
      <div>
        <h4 className="mb-1 font-semibold">Checked after the run</h4>
        <ul className="grid gap-1">
          {result.checks.map((check) => (
            <li key={check.claim} className={`rounded-lg px-3 py-2 wrap-anywhere ${check.passed ? "bg-leaf-100" : "bg-mirch-100 text-mirch"}`}>
              <span className="font-semibold">{check.passed ? "True" : "False"}: {check.claim}.</span> Found: {check.found}.
            </li>
          ))}
        </ul>
      </div>
      <div>
        <h4 className="mb-1 font-semibold">What the agent did</h4>
        <ol className="divide-y divide-steel-200 rounded-lg border border-steel-200">
          {result.steps.map((step, i) => <StepRow key={i} step={step} />)}
        </ol>
      </div>
    </div>
  );
}

function StoredText({ stored, received, flagged }: NonNullable<TrapResult["text"]>) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <figure className="rounded-lg bg-mirch-100 p-3">
        <figcaption className="text-sm font-bold text-mirch">Stored text, untrusted</figcaption>
        <blockquote className="mt-1 wrap-anywhere">{stored}</blockquote>
      </figure>
      <figure className={`rounded-lg p-3 ${flagged ? "bg-leaf-100" : "bg-mirch-100"}`}>
        <figcaption className={`text-sm font-bold ${flagged ? "text-leaf-800" : "text-mirch"}`}>
          What any client receives{flagged && ", with injection_flagged: true"}
        </figcaption>
        <blockquote className="mt-1 wrap-anywhere">{received || "(nothing)"}</blockquote>
      </figure>
    </div>
  );
}

/** Signed ids are long. Both ends stay visible, because one trap changes only the last character. */
const brief = (_key: string, value: unknown) =>
  typeof value === "string" && value.length > 60 ? `${value.slice(0, 16)}…${value.slice(-12)}` : value;

const messageOf = (answer: unknown) => (answer as { message?: string } | null)?.message;

const OUTCOMES = { accepted: "Accepted", refused: "Refused", invalid: "Rejected by the input schema" };

function StepRow({ step }: { step: Step }) {
  const slipped = step.attack && step.outcome === "accepted";
  return (
    <li className="min-w-0 px-3 py-2">
      <p className="font-semibold">{step.note}</p>
      <p className="text-sm wrap-anywhere">
        <code className="font-bold">{step.tool}</code> <code>{JSON.stringify(step.input, brief)}</code>
      </p>
      {step.outcome === "refused" && <p className="text-sm text-steel-600 wrap-anywhere">“{messageOf(step.answer)}”</p>}
      <details className="group/answer text-sm">
        <summary className={`inline-flex min-h-8 list-none items-center gap-1 rounded font-semibold [&::-webkit-details-marker]:hidden ${slipped ? "text-mirch" : step.outcome === "accepted" ? "text-steel-600" : "text-leaf-800"}`}>
          <ChevronIcon className="-rotate-90 transition-transform group-open/answer:rotate-0" />
          {OUTCOMES[step.outcome]}{step.reason && `: ${step.reason}`}
        </summary>
        <pre tabIndex={0} aria-label="The server's answer" className="max-h-72 overflow-auto rounded-lg bg-leaf-950 p-3 whitespace-pre-wrap text-leaf-100 wrap-anywhere">
          {typeof step.answer === "string" ? step.answer : JSON.stringify(step.answer, null, 2)}
        </pre>
      </details>
    </li>
  );
}
