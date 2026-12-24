import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream, readFileSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "pg";
import { MUTATIONS } from "./mutations";

/* Builds a private copy of the app and runs it with `next start` against its own database. */

const REPO = path.resolve(import.meta.dirname, "..");
/** Set TWIGGY_HTTP_SOURCE to test a frozen copy instead of the working tree. */
const SOURCE = path.resolve(process.env.TWIGGY_HTTP_SOURCE ?? REPO);
const PG = process.env.TWIGGY_HTTP_PG ?? "postgres://twiggy:twiggy@127.0.0.1:5455";
// The whole project is copied, as a deployment would. `next build` type-checks only what is shipped, by tsconfig.build.json.
// The tests, evals and scripts are checked by `npm run typecheck`, which uses tsconfig.json.
const LEFT_OUT = new Set(["node_modules", ".next", ".git", ".claude", ".vercel", "next-env.d.ts", "tsconfig.tsbuildinfo"]);

/** What `next build` printed, kept in the copy for the tests. */
export const BUILD_LOG = "build-output.log";

export type Running = { url: string; databaseUrl: string; secret: string; dir: string; pid: number; log: string };

export async function sql(url: string, text: string, values: unknown[] = []) {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query(text, values)).rows;
  } finally {
    await client.end();
  }
}

/** The parent environment is not inherited, so no real key or database can reach the server. */
const cleanEnv = (extra: Record<string, string> = {}) => ({
  PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", NEXT_TELEMETRY_DISABLED: "1", NODE_ENV: "production", ...extra,
}) as NodeJS.ProcessEnv;

function run(dir: string, args: string[], env: NodeJS.ProcessEnv) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: dir, env });
    let output = "";
    child.stdout.on("data", (d) => { output += d; });
    child.stderr.on("data", (d) => { output += d; });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve(output) : reject(new Error(`${args.join(" ")} exited with ${code}\n${output.slice(-4000)}`))));
  });
}

async function applyMutation(dir: string, name: string) {
  if (!MUTATIONS[name]) throw new Error(`Unknown mutation ${name}`);
  for (const { file, find, replace } of MUTATIONS[name].edits) {
    const target = path.join(dir, file);
    const before = await readFile(target, "utf8");
    if (!before.includes(find)) throw new Error(`Mutation ${name}: text not found in ${file}: ${find}`);
    await writeFile(target, before.replace(find, () => replace));
  }
}

export async function buildCopy(): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    const dir = await mkdtemp(path.join(tmpdir(), "twiggy-http-"));
    try {
      await cp(SOURCE, dir, {
        recursive: true,
        filter: (from) => !LEFT_OUT.has(path.relative(SOURCE, from)) && !path.basename(from).startsWith(".env"),
      });
      // Turbopack refuses a symlink that leaves the project, so node_modules is hard-linked.
      await new Promise<void>((resolve, reject) => {
        spawn("cp", ["-al", path.join(REPO, "node_modules"), path.join(dir, "node_modules")])
          .on("error", reject).on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`cp -al exited with ${code}`))));
      });
      for (const name of process.env.TWIGGY_HTTP_MUTATION?.split(";") ?? []) await applyMutation(dir, name);
      console.log(`[http] copied ${SOURCE} at ${new Date().toISOString()} to ${dir}`);
      const output = await run(dir, ["node_modules/next/dist/bin/next", "build"], cleanEnv());
      await writeFile(path.join(dir, BUILD_LOG), output);
      return dir;
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      if (attempt === 4 || process.env.TWIGGY_HTTP_MUTATION) throw error;
      console.log(`[http] build ${attempt} failed, perhaps a file was being edited. Retrying in 10 s.\n${String(error).slice(0, 1500)}`);
      await new Promise((resolve) => setTimeout(resolve, 10_000));
    }
  }
}

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const probe = createServer().on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

async function stopProcess(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  const force = setTimeout(() => child.kill("SIGKILL"), 4000);
  await exited;
  clearTimeout(force);
}

/** A server with its own seeded database. `stop` ends the process by its id and drops the database. */
export async function startServer(dir: string, env: Record<string, string> = {}): Promise<Running & { stop: () => Promise<void> }> {
  const name = `twiggy_http_${randomBytes(6).toString("hex")}`;
  const databaseUrl = `${PG}/${name}`;
  await sql(`${PG}/postgres`, `create database ${name}`);
  let child: ChildProcess | undefined;
  const stop = async () => {
    if (child) await stopProcess(child);
    await sql(`${PG}/postgres`, `drop database if exists ${name} with (force)`);
  };
  try {
    await sql(databaseUrl, `alter database ${name} set synchronous_commit = off`);
    await run(dir, ["node_modules/tsx/dist/cli.mjs", "scripts/seed.ts"], cleanEnv({ DATABASE_URL: databaseUrl }));
    const secret = randomBytes(32).toString("hex");
    const port = await freePort();
    const log = path.join(dir, `${name}.log`);
    const offline = `--import=${pathToFileURL(path.join(import.meta.dirname, "offline.mjs"))}`;
    child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port), "-H", "127.0.0.1"], {
      cwd: dir, env: cleanEnv({ DATABASE_URL: databaseUrl, CONFIRMATION_SECRET: secret, NODE_OPTIONS: offline, ...env }),
    });
    const sink = createWriteStream(log);
    child.stdout!.pipe(sink, { end: false });
    child.stderr!.pipe(sink, { end: false });
    const url = `http://127.0.0.1:${port}`;
    for (let tries = 0; ; tries++) {
      if (child.exitCode !== null || tries > 150) throw new Error(`The server did not start.\n${readFileSync(log, "utf8")}`);
      if (await fetch(`${url}/api/profile`).then((r) => r.status === 401 || (r.status === 500 && Object.values(env).includes("")), () => false)) break; // 500: a test took a setting away
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return { url, databaseUrl, secret, dir, pid: child.pid!, log, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
