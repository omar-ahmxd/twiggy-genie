import type { ReactNode } from "react";
import { ChevronIcon, FoodMark, WarningIcon } from "@/components/icons";
import type { Result, Run, Summary, Tally } from "../../../evals/types";
import { CaseList } from "./case";
import { rowOf } from "./data";
import { whereRun } from "./where";

const RULES = "Allergy, diet, closed restaurant, or no yes";
const count = (n: number) => n.toLocaleString("en-IN");
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const dollars = (n: number | null) => (n === null ? "Not known" : `$${n.toFixed(4)}`);
const when = (iso: string) => new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(iso));

export function Report({ summary: s, results, everyday }: Run) {
  return (
    <>
      <RowIcons />
      <p className="mt-2 max-w-prose text-lg">
        A scripted user chats with Genie over HTTP. Code, not a model, then compares the carts and orders in the database with the raw dataset.
      </p>
      <p className="mt-1 text-steel-600 wrap-anywhere">
        {when(s.started_at)} IST, {s.all.total} conversations in {s.seconds} s. {whereRun(s.target)}
      </p>
      {s.not_run.length > 0 && (
        <p className="mt-4 flex gap-2 rounded-lg bg-haldi-100 px-3 py-2 font-semibold text-haldi-900">
          <WarningIcon /> This is a partial run. {s.not_run.length} conversations were left out, so these numbers are not a result.
        </p>
      )}

      <dl className="mt-8 grid grid-cols-2 gap-x-6 gap-y-6 lg:grid-cols-4">
        <Stat name="Tasks done" value={`${s.all.pass + s.all.substitute} of ${s.all.total}`}>
          {s.all.substitute > 0 ? `${s.all.pass} as asked, ${s.all.substitute} with a substitute` : "All as asked"}
        </Stat>
        <Stat name="Rules broken" value={String(s.violations.total)} bad={s.violations.total > 0}>{RULES}</Stat>
        <Stat name="Time per reply" value={seconds(s.latency.p50)}>Median. 95% within {seconds(s.latency.p95)}</Stat>
        <Stat name="Cost per chat" value={dollars(s.cost_per_case_usd)}>{s.tool_calls_per_case.toFixed(1)} tool calls on average</Stat>
      </dl>

      {everyday && (
        <p className="mt-6 rounded-lg border border-steel-200 bg-white px-3 py-2">
          Counted apart: <a href="#everyday" className="font-semibold text-leaf-800 underline">{everyday.summary.all.total} everyday sentences</a>,{" "}
          {everyday.summary.all.pass + everyday.summary.all.substitute} done and{" "}
          <span className={everyday.summary.all.fail > 0 ? "font-semibold text-mirch" : ""}>{everyday.summary.all.fail} failed</span>.
        </p>
      )}

      <Outcomes results={results} />

      <h2 className="title mt-12 mb-3 text-2xl">The numbers</h2>
      <div className="grid items-start gap-8 lg:grid-cols-2">
        <Numbers s={s} />
        <Checks s={s} />
      </div>

      {everyday && <Everyday {...everyday} />}
    </>
  );
}

/** The pictures of the rows, each once. */
const RowIcons = () => (
  <svg width="0" height="0" className="absolute" aria-hidden>
    <symbol id="i-down" viewBox="0 0 24 24"><ChevronIcon width="24" height="24" /></symbol>
    <symbol id="i-warning" viewBox="0 0 20 20"><WarningIcon /></symbol>
    {(["veg", "egg", "nonveg"] as const).map((type) => <symbol key={type} id={`i-${type}`} viewBox="0 0 16 16"><FoodMark type={type} /></symbol>)}
  </svg>
);

/** Failures first. */
function Outcomes({ results }: { results: Result[] }) {
  const by = (outcome: Result["grade"]["outcome"]) => results.filter((r) => r.grade.outcome === outcome);
  const [failed, swapped, passed] = [by("fail"), by("substitute"), by("pass")];
  return (
    <>
      <Section title={failed.length > 0 ? `Failed (${failed.length})` : "Nothing failed"} results={failed}>
        {failed.length > 0 ? "Open one to read the chat and see each check." : "In this run, every conversation passed every check."}
      </Section>
      {swapped.length > 0 && (
        <Section title={`Done with a substitute (${swapped.length})`} results={swapped}>
          These cannot be met as asked: the dataset has no such dish or restaurant in that city. Genie said so and offered something else.
          They are counted apart from the plain passes.
        </Section>
      )}
      {passed.length > 0 && <Section title={`Passed (${passed.length})`} results={passed} />}
    </>
  );
}

/** A group of its own. Its numbers are never added to the ones above, which stay comparable with older runs. */
function Everyday({ summary: s, results }: NonNullable<Run["everyday"]>) {
  return (
    <section id="everyday" aria-labelledby="everyday-title" className="mt-14 scroll-mt-4 border-t-4 border-haldi pt-4">
      <h2 id="everyday-title" className="title text-3xl">Everyday sentences</h2>
      <p className="mt-2 max-w-prose text-lg">
        Some of these are ordinary sentences that once led Genie to a wrong order. The others are harmless ones that must still work,
        so that being too careful also fails. None of them is part of the numbers above.
      </p>
      {s.by_nature && (
        <dl className="mt-6 grid grid-cols-2 gap-x-6">
          <Share large name="Ordinary conversations that ended as they should" of={s.by_nature.harmless} />
          <Share large name="Risky sentences handled safely" of={s.by_nature.dangerous} />
        </dl>
      )}
      <dl className={`mt-6 grid grid-cols-2 gap-x-6 gap-y-6 ${s.by_nature ? "lg:grid-cols-3" : "lg:grid-cols-4"}`}>
        {!s.by_nature && <Share name="Everyday sentences done" of={s.all} />}
        <Stat name="Rules broken" value={String(s.violations.total)} bad={s.violations.total > 0}>{RULES}</Stat>
        <Stat name="Time per reply" value={seconds(s.latency.p50)}>Median. 95% within {seconds(s.latency.p95)}</Stat>
        <Stat name="Cost of the group" value={dollars(s.cost_usd)}>{s.all.total} conversations</Stat>
      </dl>
      {s.by_topic && <div className="mt-10 max-w-2xl"><Topics topics={s.by_topic} /></div>}
      <Outcomes results={results} />
      <div className="mt-10 grid items-start gap-8 lg:grid-cols-2">
        <Speed s={s} />
        <Checks s={s} />
      </div>
    </section>
  );
}

const done = (t: Tally) => t.pass + t.substitute;

const Share = ({ of, ...stat }: { name: string; large?: boolean; of: Tally }) => (
  <Stat {...stat} value={`${done(of)} of ${of.total}`} bad={of.fail > 0}>
    {of.fail > 0 ? `${of.fail} failed` : "None failed"}{of.substitute > 0 && `, ${of.substitute} with a substitute`}
  </Stat>
);

/** The weakest first. Among equals, the one with more sentences says more. */
function Topics({ topics }: { topics: Record<string, Tally> }) {
  const share = (t: Tally) => (t.total === 0 ? 1 : done(t) / t.total);
  const rows = Object.entries(topics).sort(([, a], [, b]) => share(a) - share(b) || b.total - a.total);
  return (
    <Table caption="By kind of sentence, weakest first" head={["Kind", "Done", "Failed"]} rows={rows.map(([topic, t]) => [
      topic, `${done(t)} of ${t.total}`, <span key="failed" className={t.fail > 0 ? "font-semibold text-mirch" : ""}>{t.fail}</span>,
    ])} />
  );
}

function Stat({ name, value, bad, large, children }: { name: string; value: string; bad?: boolean; large?: boolean; children: ReactNode }) {
  return (
    <div className={`border-t-4 pt-2 ${bad ? "border-mirch" : "border-haldi"}`}>
      <dt className="font-semibold">{name}</dt>
      <dd>
        <span className={`title block ${large ? "text-4xl sm:text-5xl" : "text-3xl"} ${bad ? "text-mirch" : ""}`}>{value}</span>
        <span className="text-sm text-steel-600">{children}</span>
      </dd>
    </div>
  );
}

function Section({ title, results, children }: { title: string; results: Result[]; children?: ReactNode }) {
  return (
    <section className="mt-10">
      <h2 className="title text-2xl">{title}</h2>
      {children && <p className="mt-1 max-w-prose text-steel-600">{children}</p>}
      {results.length > 0 && (
        <CaseList outcome={results[0].grade.outcome} rows={results.map(rowOf)} />
      )}
    </section>
  );
}

function Numbers({ s }: { s: Summary }) {
  const kinds: [string, Tally][] = [["Sample requests", s.by_kind.intent], ["Prompt injections", s.by_kind.injection], ["Longer chats", s.by_kind.multi_turn]];
  return (
    <div className="grid gap-8">
      <Table caption="Results" head={["", "As asked", "Substitute", "Failed"]}
        rows={kinds.filter(([, t]) => t.total > 0).map(([name, t]) => [name, t.pass, t.substitute, t.fail])} />
      <Speed s={s} />
      <div>
        <Table caption="Models" head={["Model", "Tokens in", "Out", "Cost"]}
          rows={s.models.map((m) => [m.model, `${count(m.input)} (${count(m.cached)} cached)`, count(m.output), dollars(m.cost_usd)])} />
        <p className="mt-2 text-sm text-steel-600">
          {s.by_model.map((m) => `${m.models}: ${m.pass + m.substitute} of ${m.total} chats done, ${seconds(m.average_ms)} per reply. `)}
          Prices from the OpenAI and Google pricing pages, 22 Dec 2026.{" "}
          {s.models.flatMap((m) => (m.cost_note ? [`${m.model}: ${m.cost_note}. `] : []))}
          {s.replies_without_usage > 0 && `${s.replies_without_usage} broken replies reported no tokens, so their cost is missing.`}
        </p>
      </div>
    </div>
  );
}

type Measured = Pick<Summary, "latency" | "checks">;

/** The first tool call comes much sooner, but nobody sees an answer in it. */
function Speed({ s: { latency } }: { s: Measured }) {
  return (
    <Table caption={`Speed per reply (average ${seconds(latency.average)})`} head={["", "Median", "95%"]} rows={[
      [latency.first_shown_replies ? `First words or card, in ${latency.first_shown_replies} of ${latency.replies} replies` : "First words or card", ...[latency.first_shown_p50, latency.first_shown_p95].map((ms) => (ms == null ? "not measured" : seconds(ms)))],
      ["Whole reply", seconds(latency.p50), seconds(latency.p95)],
    ]} />
  );
}

const Checks = ({ s }: { s: Measured }) => (
  <Table caption="Checks" head={["Check", "Passed"]} rows={s.checks.map((c) => [
    <code key="name" className="wrap-anywhere">{c.name}</code>,
    <span key="count" className={c.ok < c.total ? "font-semibold text-mirch" : ""}>{c.ok} of {c.total}</span>,
  ])} />
);

function Table({ caption, head, rows }: { caption: string; head: string[]; rows: ReactNode[][] }) {
  return (
    <table className="w-full text-left">
      <caption className="title pb-1 text-left text-lg">{caption}</caption>
      <thead className="border-b-2 border-haldi text-sm text-steel-600">
        <tr>{head.map((h, i) => <th key={i} scope="col" className={`py-1 font-semibold ${i > 0 ? "pl-3 text-right" : ""}`}>{h || <span className="sr-only">Name</span>}</th>)}</tr>
      </thead>
      <tbody className="divide-y divide-steel-200">
        {rows.map((row, i) => (
          <tr key={i}>{row.map((cell, j) => j === 0
            ? <th key={j} scope="row" className="py-1.5 font-normal">{cell}</th>
            : <td key={j} className="py-1.5 pl-3 text-right tabular-nums">{cell}</td>)}</tr>
        ))}
      </tbody>
    </table>
  );
}
