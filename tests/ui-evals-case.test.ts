import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Result, Run } from "../evals/types";
import { GET } from "../src/app/api/evals/[id]/route";
import { ConversationView } from "../src/app/evals/conversation";
import { conversationOf, rowOf } from "../src/app/evals/data";
import { Report } from "../src/app/evals/report";

const run: Run = JSON.parse(readFileSync(path.join(process.cwd(), "evals/runs/latest.json"), "utf8"));
const all: Result[] = [...run.results, ...(run.everyday?.results ?? [])];
const get = (id: string) => GET(new Request(`http://localhost/api/evals/${id}`), { params: Promise.resolve({ id }) });

describe("the /evals page", () => {
  const html = renderToStaticMarkup(createElement(Report, run));
  it("stays small, because the conversations are not in it", () => expect(html.length).toBeLessThan(200_000));
  it("gives the browser only what a row shows, as this data is in the HTML two more times", () => {
    expect(new Set(all.flatMap((r) => Object.keys(rowOf(r))))).toEqual(new Set(["id", "text", "mark", "about", "notes"]));
    expect(JSON.stringify(all.map(rowOf)).length).toBeLessThan(60_000);
  });
  it("has a row for every case, with an address and a plain link to its conversation", () => {
    for (const { case: { id } } of all) {
      expect(html, id).toContain(`id="${id}"`);
      expect(html, id).toContain(`href="/api/evals/${id}"`);
    }
  });
});

describe("GET /api/evals/[id]", () => {
  it("answers with every reply and every check of the case", async () => {
    for (const { case: { id }, turns, grade } of all) {
      const response = await get(id);
      expect(response.status, id).toBe(200);
      const body = await response.json();
      expect(body.turns.map((t: { said: string }) => t.said), id).toEqual(turns.map((t) => t.said));
      expect(body.turns.map((t: { tools: unknown[] }) => t.tools.length), id).toEqual(turns.map((t) => t.tools.length));
      expect(body.grade.checks, id).toEqual(grade.checks);
      expect(body.grade.violations, id).toEqual(grade.violations);
    }
  });
  it("never sends a confirmation id or an idempotency key", async () => {
    const bodies = await Promise.all(all.map(async (r) => (await get(r.case.id)).json()));
    const signed = bodies.flatMap((b) => b.turns).flatMap((t) => t.tools).flatMap(({ input }) =>
      Object.entries(input ?? {}).filter(([key]) => /confirmation|idempotency|token/i.test(key)).map(([, value]) => value));
    expect(signed.length).toBeGreaterThan(10);
    expect(new Set(signed)).toEqual(new Set(["(hidden)"]));
  });
  it.each(["nothing", "__proto__", "../latest", ""])("answers 404 to %j", async (id) => {
    const response = await get(id);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "This run has no such case." });
  });
});

it("an opened case shows the chat, a broken end and the failed checks", () => {
  const broken = { ...all[0], error: "socket hang up", grade: { ...all[0].grade, violations: [{ rule: "diet" as const, detail: "Chicken for a vegetarian" }], checks: [{ name: "one_line", ok: false, why: "Expected ₹2744" }] } };
  const html = renderToStaticMarkup(createElement(ConversationView, conversationOf(broken)));
  for (const words of ["socket hang up", "Rule broken: diet.", "Chicken for a vegetarian", "one_line", "Expected ₹2,744", all[0].turns[0].user]) expect(html).toContain(words);
});
