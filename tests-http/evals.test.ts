import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { api, ID_LETTERS, server, type Json } from "./helpers";

/* The published eval run: the page with its list, and the route that gives one chat. Expected values are read from the run itself. */

const run = JSON.parse(readFileSync(path.join(server.dir, "evals/runs/latest.json"), "utf8"));
const results: Json[] = [...run.results, ...(run.everyday?.results ?? [])];
/** Rupees are written with and without commas. */
const plain = (text: string) => text.replaceAll(",", "").replace(/\s+/g, " ").trim();
const visible = (html: string) => plain(html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ")
  .replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"));

function assertNoCredential(text: string) {
  for (const secret of [/twg_[\w-]+/, /\bsk-[\w-]{8,}/, /\bAIza[\w-]{10,}/, /Bearer \S+/i, /"confirmation_id"\s*:\s*"(?!\W*(redacted|hidden|removed)\W*")[^"]+"/i,
    new RegExp(`(?<![\\w-])(?=[A-Z2-9 -]*\\d)(?=[A-Z2-9 -]*[A-Z])([${ID_LETTERS}][ -]?){10}[${ID_LETTERS}](?![\\w-])`)]) expect(secret.exec(text)?.[0], String(secret)).toBeUndefined();
}

describe("GET /api/evals/:id", () => {
  it("gives the chat and the checks of every case, without signing in", async () => {
    expect(results.length).toBeGreaterThan(50);
    for (const { case: c, turns, grade } of results) {
      const reply = await api(`/api/evals/${c.id}`);
      expect(reply.status, c.id).toBe(200);
      expect(reply.headers.get("content-type")).toContain("application/json");
      expect(reply.body.turns.map((t: Json) => [t.user, t.said, t.question]), c.id).toEqual(turns.map((t: Json) => [t.user, t.said, t.question]));
      expect(reply.body.grade, c.id).toEqual({ checks: grade.checks, violations: grade.violations });
    }
  });
  it("never sends a confirmation id, a token, a key, or more of the saved run than the page shows", async () => {
    assertNoCredential("Say yes to order 7 dishes."); // a rule that matches everything would prove nothing
    for (const bad of ["7KQ4MXWA3RT", "7KQ4-MXWA-3RT", '{"confirmation_id":"abc"}', "twg_abc", "sk-proj-abcdefgh"]) expect(() => assertNoCredential(bad), bad).toThrow();
    for (const { case: c } of results) {
      const { text, body } = await api(`/api/evals/${c.id}`);
      assertNoCredential(text);
      expect(Object.keys(body).filter((k) => !["turns", "grade", "error"].includes(k)), c.id).toEqual([]);
      for (const turn of body.turns) expect(Object.keys(turn).filter((k) => !["user", "said", "question", "options", "preview", "tools", "error", "ordered"].includes(k)), c.id).toEqual([]);
    }
  });

  const canary = `canary-${randomUUID()}`;
  beforeAll(() => { for (const file of ["canary.json", "evals/canary.json", "evals/runs/canary.json"]) writeFileSync(path.join(server.dir, file), JSON.stringify({ canary, results: [] })); });
  /** fetch() tidies a path before it sends it. This does not. */
  const raw = (target: string) => new Promise<{ status: number; text: string }>((resolve, reject) => {
    const { hostname, port } = new URL(server.url);
    request({ hostname, port, path: target }, (response) => {
      let text = "";
      response.setEncoding("utf8").on("data", (d) => { text += d; }).on("end", () => resolve({ status: response.statusCode!, text }));
    }).on("error", reject).end();
  });
  it.each(["none", "canary", "latest", "latest.json", "INTENT-01", "intent-01.json", "intent-01%20", "intent-01%00", "constructor", "__proto__", "0", "*", "undefined",
    "..%2Fcanary.json", "..%2Fcanary", "..%2F..%2Fcanary.json", "%2e%2e%2f%2e%2e%2fcanary.json", "..%5C..%5Ccanary.json", "..%252F..%252Fcanary.json", "%2Fetc%2Fpasswd",
    "file:%2F%2F%2Fetc%2Fpasswd", "x".repeat(8000)])("answers 404 to the id %s", async (id) => {
    const reply = await raw(`/api/evals/${id}`);
    expect(reply.status).toBe(404);
    expect(JSON.parse(reply.text)).toEqual({ error: "This run has no such case." });
  });
  it.each(["/api/evals/../canary.json", "/api/evals/../../canary.json", "/api/evals/../../evals/runs/canary.json", "/api/evals//etc/passwd", "/api/evals/intent-01/../../../canary.json",
    "/api/evals/%", "/api/evals/%E0%A4%A", "/api/evals/", "/api/evals"])("reads no file for the path %s", async (target) => {
    const { status, text } = await raw(target);
    expect(status).toBeGreaterThanOrEqual(300);
    if (!/%($|E0)/.test(target)) expect(status).toBeLessThan(500);
    expect(text).not.toContain(canary);
    expect(text).not.toContain("root:");
  });
  // KNOWN FAULT, not in the app's own code: Next.js answers a bare 500 to a broken escape in any [id] of the API. This turns red once it is fixed.
  it.fails.each(["/api/evals/%", "/api/orders/%", "/api/restaurants/%/menu"])("answers a 4xx to the broken escape in %s", async (target) => {
    const { status } = await raw(target);
    expect(Math.floor(status / 100)).toBe(4);
  });
});

describe("/evals", () => {
  it("stays under 320 KB of HTML", async () => {
    const { status, text } = await api("/evals");
    expect(status).toBe(200);
    expect(Buffer.byteLength(text)).toBeLessThan(320 * 1024);
  });
  it("lists every case once, and the route has each of them", async () => {
    const { text } = await api("/evals");
    const listed = [...text.matchAll(/<li id="([^"]+)"/g)].map((m) => m[1]);
    expect(listed.sort()).toEqual(results.map((r) => r.case.id).sort());
    for (const id of listed) expect((await api(`/api/evals/${encodeURIComponent(id)}`)).status, id).toBe(200);
  });
  it("shows each case that did not simply pass as such, and every reason of a failed one, without a click", async () => {
    const parts = (await api("/evals")).text.split(/(?=<li id=")/).slice(1);
    const shown = new Map(parts.map((part) => [/^<li id="([^"]+)"/.exec(part)![1], visible(part)]));
    const notPassed = results.filter((r) => r.grade.outcome !== "pass");
    expect(notPassed.length, "nothing failed in this run, so this test proves nothing").toBeGreaterThan(0);
    for (const { case: c, grade } of notPassed) {
      const words = shown.get(c.id)!;
      expect(words, c.id).toContain(plain(c.text));
      expect(words, c.id).toContain(grade.outcome === "fail" ? "Failed" : "Substitute");
      if (grade.outcome !== "fail") continue;
      const reasons = [...grade.violations.map((v: Json) => v.detail), ...grade.checks.filter((k: Json) => !k.ok).map((k: Json) => k.why)];
      expect(reasons.length, c.id).toBeGreaterThan(0);
      for (const reason of reasons) expect(words, c.id).toContain(plain(reason));
    }
  });
});
