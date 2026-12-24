import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { DIET_LABELS, rupees } from "@/components/labels";
import type { Case, Grade, Result, Run, Turn } from "../../../evals/types";

const MARK = { veg: "veg", jain: "veg", eggetarian: "egg", nonveg: "nonveg" } as const;

/** What the list shows of a case, in ready words: Next.js puts this data into the HTML twice, besides the list itself. */
export type Row = Pick<Case, "id" | "text"> & { mark: "veg" | "egg" | "nonveg"; about: string[]; notes?: string[] };
/** What a case shows once it is opened. */
export type Conversation = {
  turns: (Pick<Turn, "user" | "said" | "question" | "options" | "preview" | "tools" | "error"> & { ordered: number | null })[];
  grade: Pick<Grade, "checks" | "violations">;
  error?: string;
};

/** Next.js finds this path while building and ships the file with /evals and /api/evals/[id]. */
export function latestRun(): Run | null {
  const file = path.join(process.cwd(), "evals/runs/latest.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}

export function allResults(): Result[] {
  const run = latestRun();
  return run ? [...run.results, ...(run.everyday?.results ?? [])] : [];
}

export function rowOf({ case: { id, text, profile, nature, topic }, grade }: Result): Row {
  const about = [
    DIET_LABELS[profile.diet],
    profile.allergens.length > 0 && `No ${profile.allergens.join(", ").replaceAll("_", " ")}`,
    profile.city,
    profile.budget !== undefined && `${rupees(profile.budget)} budget`,
    nature && (nature === "harmless" ? "Ordinary" : "Risky"),
    topic,
  ].filter((words) => typeof words === "string");
  const problems = [...grade.violations.map((v) => v.detail), ...grade.checks.filter((k) => !k.ok).map((k) => k.why)];
  const notes = grade.outcome === "substitute" ? grade.checks.filter((k) => /substitute/.test(k.name)).map((k) => k.why) : [...new Set(problems)];
  return { id, text, mark: MARK[profile.diet], about, ...(notes.length > 0 && { notes }) };
}

export function conversationOf({ turns, grade, error }: Result): Conversation {
  return {
    turns: turns.map(({ user, said, question, options, preview, tools, after, error }) => ({
      user, said, question, options, preview, tools, error, ordered: after?.orders[0]?.total ?? null,
    })),
    grade: { checks: grade.checks, violations: grade.violations },
    error,
  };
}
