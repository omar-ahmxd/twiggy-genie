import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { cartSchema, dishSchema, SORTS, TOOLS, type ToolName } from "../src/contracts";

/* TOOLS.md is what people and agents build against, so its fields and codes are compared with the schemas that the server publishes. */
const DOC = readFileSync("TOOLS.md", "utf8");
const names = Object.keys(TOOLS) as ToolName[];
const section = (name: ToolName) => {
  const at = DOC.indexOf(`. ${name}\n`);
  expect(at, name).toBeGreaterThan(0);
  return DOC.slice(at, DOC.indexOf("\n## ", at));
};
/** "a, b?, items[{c, d}], order{e}" -> a, b, items, order. What is nested has its own check. */
function fields(list: string): string[] {
  let depth = 0;
  const top = [...list].filter((c) => { if ("[{".includes(c)) depth++; else if ("]}".includes(c)) depth--; else return depth === 0; return false; }).join("");
  return top.split(",").map((f) => f.trim().replace(/[?:].*$/, "")).filter(Boolean).sort();
}
/** What stands between a bracket and the one that closes it. */
function inside(text: string, before: string): string {
  const from = text.indexOf(before) + before.length;
  expect(from, before).toBeGreaterThan(before.length);
  let depth = 1, end = from;
  for (; depth > 0 && end < text.length; end++) depth += "[{".includes(text[end]) ? 1 : "]}".includes(text[end]) ? -1 : 0;
  return text.slice(from, end - 1);
}
const keys = (schema: { shape: object }) => Object.keys(schema.shape).sort();
const output = (name: ToolName) => TOOLS[name].output.shape as Record<string, z.ZodType>;
/** Through optional and array to the object. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const object = (schema: any): { shape: object } => (schema.shape ? schema : object(schema.def.innerType ?? schema.def.element));

describe.each(names)("%s", (name) => {
  it("names every refusal in its table, and no other", () => {
    const reason = output(name).reason as unknown as undefined | { def: { innerType: { options: string[] } } };
    const table = section(name).split("| Refusal | Cause |")[1] ?? "";
    const codes = [...table.matchAll(/^\| ([a-z_]+(?:, [a-z_]+)*) \|/gm)].flatMap((m) => m[1].split(", "));
    expect(codes.sort()).toEqual([...(reason?.def.innerType.options ?? [])].sort());
  });
  it("names every input", () => {
    for (const key of Object.keys(TOOLS[name].input.shape)) expect(section(name)).toMatch(new RegExp(`\\b${key}\\b`));
  });
  it("names every output field", () => {
    const common = ["ok", "message", "reason", "offending", "alternatives"];
    for (const key of Object.keys(output(name)).filter((k) => !common.includes(k))) expect(section(name), key).toMatch(new RegExp(`\\b${key}\\b`));
  });
});
it("lists the exact fields of the shared shapes", () => {
  expect(fields(/^`Dish`: `(.*)`$/m.exec(DOC)![1])).toEqual(keys(dishSchema));
  expect(fields(/^`Cart`: `(.*)`$/m.exec(DOC)![1])).toEqual(keys(cartSchema));
  expect(fields(inside(section("search_restaurants"), "`restaurants[{"))).toEqual(keys(object(output("search_restaurants").restaurants)));
  expect(fields(inside(section("place_order"), "`order{"))).toEqual(keys(object(output("place_order").order)));
});
it("names every way to sort", () => { for (const sort of SORTS) expect(section("search_restaurants")).toContain(`\`${sort}\``); });
it("gives the checks of place_order in the order of its table", () => {
  const table = [...section("place_order").split("| Refusal | Cause |")[1].matchAll(/^\| ([a-z_]+)/gm)].map((m) => m[1]);
  expect(table).toEqual(["confirmation_invalid", "idempotency_key_reused", "confirmation_expired", "confirmation_used", "cart_changed", "allergen", "reconfirm_required"]);
});
