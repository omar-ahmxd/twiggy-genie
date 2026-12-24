"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/components/api";
import { withCommas } from "@/components/labels";
import type { Grade } from "../../../evals/types";
import { ConversationView } from "./conversation";
import type { Conversation, Row } from "./data";

type Outcome = Grade["outcome"];

const TAG = { pass: "Passed", substitute: "Substitute", fail: "Failed" } as const;

/** Drawn once, in <RowIcons>: 160 rows with their own copies would be most of the page. */
const Icon = ({ name }: { name: string }) => <svg aria-hidden><use href={`#i-${name}`} /></svg>;

export const CaseList = ({ outcome, rows }: { outcome: Outcome; rows: Row[] }) => (
  <ul className="cases">{rows.map((row) => <CaseRow key={row.id} row={row} outcome={outcome} />)}</ul>
);

/** One case: the request and the verdict. The chat and all checks are fetched when it is opened, by a click, a key or a link to #id. */
function CaseRow({ row: c, outcome }: { row: Row; outcome: Outcome }) {
  const details = useRef<HTMLDetailsElement>(null);
  const [opened, setOpened] = useState(false);
  const [chat, setChat] = useState<Conversation | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const busy = useRef(false);
  const address = `/api/evals/${c.id}`;

  const load = useCallback(async () => {
    if (busy.current) return;
    busy.current = true; // stays shut after a success: a saved chat never changes
    setOpened(true);
    setProblem(null);
    const { data, error } = await api<Conversation>(address);
    if (data) return setChat(data);
    setProblem(error);
    busy.current = false;
  }, [address]);

  useEffect(() => {
    const follow = () => {
      if (details.current && decodeHash() === c.id) details.current.open = true; // this fires onToggle
    };
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [c.id]);

  return (
    <li id={c.id} className={outcome}>
      <details ref={details} onToggle={(e) => { if (e.currentTarget.open) void load(); }}>
        <summary>
          <Icon name="down" />
          <span>
            <b>{c.text}</b><i>{TAG[outcome]}</i>
            <small>
              <span className={c.mark}><Icon name={c.mark} />{c.about[0]}</span>
              {c.about.slice(1).map((words) => <span key={words}>{words}</span>)}
              <code>{c.id}</code>
            </small>
            {c.notes?.map((note) => <span key={note}>{outcome === "fail" && <Icon name="warning" />}{withCommas(note)}</span>)}
          </span>
        </summary>
        <div>
          {chat ? <ConversationView {...chat} />
            : problem ? (
              <p role="alert" className="text-mirch">
                {problem} <button type="button" onClick={() => void load()} className="min-h-8 font-semibold underline">Try again</button>
              </p>
            )
            : opened ? <p role="status" className="text-steel-600">Loading the chat</p>
            : <a href={address}>The chat and its checks, as data</a> /* without JavaScript */}
          {chat && <a href={`#${c.id}`} className="justify-self-start font-semibold text-leaf-800 underline">Link to this case</a>}
        </div>
      </details>
    </li>
  );
}

function decodeHash() {
  try { return decodeURIComponent(location.hash.slice(1)); } catch { return ""; }
}
