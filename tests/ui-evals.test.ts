import { expect, it } from "vitest";
import { whereRun } from "../src/app/evals/where";

it.each(["http://localhost:3458", "http://127.0.0.1:3000", "http://[::1]:3000"])("%s was a developer's computer", (target) => {
  expect(whereRun(target)).toBe("They ran against a copy of this app on the developer’s computer, not on the live site.");
});
it("a public address is named", () => expect(whereRun("https://twiggy.example.app/")).toBe("They ran against https://twiggy.example.app."));
it("an address that cannot be read is shown as it is", () => expect(whereRun("staging")).toBe("They ran against staging."));
