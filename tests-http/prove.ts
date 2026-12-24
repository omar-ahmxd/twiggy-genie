import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { MUTATIONS } from "./mutations";

/* Run: npx tsx tests-http/prove.ts. Runs the suite unbroken, then once per group of faults, one run at a time.
   Numbers after the name run only those groups: npx tsx tests-http/prove.ts 4 8 */

const root = path.resolve(import.meta.dirname, "..");
type Report = { testResults: { assertionResults: { fullName: string; status: string }[] }[] };

function results(mutations: string[] = []): Promise<Map<string, string>> {
  const report = path.join(tmpdir(), `twiggy-http-report-${process.pid}.json`);
  return new Promise((resolve, reject) => {
    let output = "";
    const child = spawn(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "--config", "tests-http/vitest.config.mts", "--reporter=json", `--outputFile=${report}`], {
      cwd: root, env: { ...process.env, ...(mutations.length > 0 && { TWIGGY_HTTP_MUTATION: mutations.join(";") }) },
    });
    child.stdout.on("data", (d) => { output += d; });
    child.stderr.on("data", (d) => { output += d; });
    child.on("exit", () => {
      try {
        if (!existsSync(report)) throw new Error("no report");
        const { testResults } = JSON.parse(readFileSync(report, "utf8")) as Report;
        rmSync(report);
        // A fault that does not compile proves nothing.
        if (testResults.length === 0) throw new Error("no tests");
        resolve(new Map(testResults.flatMap((f) => f.assertionResults.map((t) => [t.fullName, t.status]))));
      } catch { reject(new Error(`The suite did not run.\n${output.slice(-3000)}`)); }
    });
  });
}
const failed = (all: Map<string, string>) => [...all].filter(([, status]) => status === "failed").map(([name]) => name);

async function main() {
  const unbroken = await results();
  console.log(`Unbroken: ${unbroken.size} tests, failing: ${failed(unbroken).join("; ") || "none"}`);
  let missed = 0;
  const only = process.argv.slice(2).map(Number);
  for (const build of new Set(Object.values(MUTATIONS).map((m) => m.build))) {
    if (only.length > 0 && !only.includes(build)) continue;
    const faults = Object.entries(MUTATIONS).filter(([, m]) => m.build === build);
    const broken = await results(faults.map(([name]) => name));
    console.log(`Build ${build}: ${failed(broken).length} failing`);
    for (const [name, { caughtBy }] of faults) {
      const caught = unbroken.get(caughtBy) === "passed" && broken.get(caughtBy) === "failed";
      if (!caught) missed++;
      console.log(`  ${caught ? "caught" : "MISSED"}: ${name} <- ${caughtBy}`);
    }
  }
  process.exitCode = missed ? 1 : 0;
}
void main();
