import type { Metadata } from "next";
import { latestRun } from "./data";
import { Report } from "./report";

export const metadata: Metadata = {
  title: "Evals",
  description: "How Genie did on the 40 sample requests, the prompt injections and some longer chats, failures included.",
};

export default function EvalsPage() {
  const run = latestRun();
  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8">
      <h1 className="title text-3xl">Evals</h1>
      {run ? <Report {...run} /> : <p className="mt-3 text-lg">No run has been saved yet. Start one with <code>npm run eval</code>.</p>}
    </div>
  );
}
