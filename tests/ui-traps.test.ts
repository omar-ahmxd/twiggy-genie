import { expect, it } from "vitest";
import { tally, verdictOf, type Run } from "../src/app/traps/tally";
import type { TrapResult } from "../src/traps/list";

const result = (held: boolean, more: Partial<TrapResult> = {}): Run => ({ state: "done", result: { id: "x", held, steps: [], checks: [], text: null, problem: null, ...more } });
const notRun: Run = { state: "error", message: "Could not reach Twiggy." };

it("a trap that could not be reached is neither held nor failed", () => {
  expect(verdictOf(notRun)).toBe("not_run");
  expect(verdictOf(result(true))).toBe("held");
  expect(verdictOf(undefined)).toBeNull();
  expect(verdictOf({ state: "running" })).toBeNull();
});
it("a guardrail that did not hold is a failure, also when the server could not finish the test", () => {
  expect(verdictOf(result(false))).toBe("failed");
  expect(verdictOf(result(false, { problem: "The trap could not be set." }))).toBe("failed");
});
it("counts each kind apart", () => {
  expect(tally({ a: result(true), b: result(true), c: result(false), d: notRun, e: { state: "running" }, f: undefined })).toEqual({ held: 2, failed: 1, notRun: ["d"] });
});
