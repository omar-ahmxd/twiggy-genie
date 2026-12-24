import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { api, db, server, signUp } from "./helpers";
import { BUILD_LOG } from "./server";

/* The pages as HTML. No browser runs here, so what happens after a click is not tested. */

const PAGES = ["/", "/login", "/signup", "/profile", "/evals", "/traps"];
/** The words a person would see, without scripts and tags. React puts comments between words and values. */
const visible = (html: string) => html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ")
  .replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&").replace(/\s+/g, " ");
const open = async (page: string, cookie?: string) => {
  const reply = await api(page, { cookie });
  return { ...reply, words: visible(reply.text) };
};

type Person = Awaited<ReturnType<typeof signUp>> & { address: string };
const newPerson = async (address: string): Promise<Person> => ({ ...(await signUp({ address, allergens: ["peanut"], budget: 777 })), address });
let asha: Person, ravi: Person;
beforeAll(async () => { asha = await newPerson("17 Asha Gardens"); ravi = await newPerson("42 Ravi Towers"); });

describe("the build", () => {
  it("holds every page", () => {
    const manifest = JSON.parse(readFileSync(path.join(server.dir, ".next/server/app-paths-manifest.json"), "utf8"));
    const built = Object.keys(manifest).filter((r) => r.endsWith("/page") && !r.startsWith("/_")).map((r) => r.replace(/\/page$/, "") || "/");
    expect(built.sort()).toEqual([...PAGES].sort());
  });
  it("printed no warning", () => {
    const log = readFileSync(path.join(server.dir, BUILD_LOG), "utf8");
    expect(log).toContain("Compiled successfully");
    expect(log.split("\n").filter((line) => /warn|deprecat|error|⚠/i.test(line))).toEqual([]);
  });
});

describe("content", () => {
  it.each<[string, string, string[]]>([
    ["/", "Twiggy Genie: order food by chatting", ["Say what you’re craving.", "Vegetarian, peanut allergy", "Sign up", "Nothing is ordered without a yes"]],
    ["/login", "Log in | Twiggy Genie", ["Email", "Password", "Create an account", "Or try it without an account"]],
    ["/signup", "Sign up | Twiggy Genie", ["Create your account", "Allergies", "Shellfish", "Delivery address", "Create account"]],
    ["/evals", "Evals | Twiggy Genie", ["Evals"]],
    ["/traps", "Traps | Twiggy Genie", ["Can a bad agent break the rules?", "Run all 17 traps", "A forged confirmation id"]],
  ])("%s signed out", async (page, title, expected) => {
    const { status, text, words } = await open(page);
    expect(status).toBe(200);
    expect(text).toContain(`<title>${title}</title>`);
    expect(text.match(/<h1\b/g)).toHaveLength(1);
    for (const part of [...expected, "Log in"]) expect(words).toContain(part);
    expect(words).not.toContain("Log out");
  });
  const sendsTo = (target: string, { status, text, headers }: Awaited<ReturnType<typeof open>>) => {
    // The page streams, so the redirect can come after the status. Then the browser is told in the HTML.
    if (status === 200) expect(text).toContain(`NEXT_REDIRECT;replace;${target};307;`);
    else expect([status, headers.get("location")]).toEqual([307, target]);
  };
  it.each(["/login", "/signup"])("%s sends a signed-in user home, and nobody else", async (page) => {
    sendsTo("/", await open(page, asha.cookie));
    for (const cookie of [undefined, "twiggy_session=twg_wrong"]) expect((await open(page, cookie)).text).not.toContain("NEXT_REDIRECT");
  });
  it.each(["/", "/profile", "/evals", "/traps"])("%s signed in shows the way to the profile and out", async (page) => {
    const { status, words, text } = await open(page, asha.cookie);
    expect(status).toBe(200);
    expect(words).toContain("Log out");
    expect(text).toContain('href="/profile"');
    expect(text).not.toContain("NEXT_REDIRECT");
  });
  it("/ signed in is the chat with this user's profile, not the landing page", async () => {
    const { text, words } = await open("/", asha.cookie);
    expect(text).toContain(asha.id);
    expect(words).not.toContain("Try it now");
  });
  it("/profile signed in shows the stored details", async () => {
    const { text, words } = await open("/profile", asha.cookie);
    for (const part of [asha.email, "Save profile", "Create a token", "Your tokens"]) expect(words).toContain(part);
    expect(text).toContain(asha.address);
    expect(text).toMatch(/value="777"/);
  });
  it.each([undefined, "twiggy_session=", "other=1"])("/profile with the cookie %s answers 307 to /login, which needs no JavaScript", async (cookie) => {
    const { status, headers, text } = await open("/profile", cookie);
    expect([status, headers.get("location")]).toEqual([307, "/login"]);
    expect(text.length).toBeLessThan(100);
  });
  it.each<[string, (p: Person) => Promise<unknown>]>([
    ["invented", async () => {}],
    ["logged-out", (p) => api("/api/auth/logout", { method: "POST", cookie: p.cookie })],
    ["expired", (p) => db("update tokens set expires_at = now() - interval '1 second' where user_id = $1", [p.id])],
    ["revoked", (p) => db("update tokens set revoked_at = now() where user_id = $1", [p.id])],
    ["orphaned", (p) => db("delete from users where id = $1", [p.id])],
  ])("no page shows private data for a session cookie that is %s", async (kind, spoil) => {
    const person = await newPerson("9 Stale Street");
    expect((await open("/profile", person.cookie)).text).toContain(person.address); // it was private data
    await spoil(person);
    const cookie = kind === "invented" ? `twiggy_session=twg_${"A".repeat(43)}` : person.cookie;
    for (const page of ["/profile", "/"]) {
      const reply = await open(page, cookie);
      if (page === "/profile") sendsTo("/login", reply);
      expect(reply.words).not.toMatch(/Save profile|Log out/);
      for (const part of [person.id, person.email, person.address, "777"]) expect(reply.text.includes(part), `${page} shows ${part}`).toBe(false);
    }
  });
  it("/profile becomes private again after logging out", async () => {
    const { cookie, email } = await newPerson("1 Short Stay");
    expect((await open("/profile", cookie)).words).toContain(email);
    await api("/api/auth/logout", { method: "POST", cookie });
    expect((await open("/profile", cookie)).text).not.toContain(email);
  });
  it("/evals shows the numbers of the run in the build", async () => {
    const file = path.join(server.dir, "evals/runs/latest.json");
    const { words } = await open("/evals");
    if (!existsSync(file)) return expect(words).toContain("No run has been saved yet.");
    const { summary, results, everyday } = JSON.parse(readFileSync(file, "utf8"));
    expect(words).toContain(`Tasks done ${summary.all.pass + summary.all.substitute} of ${summary.all.total}`);
    expect(words).toContain(`Rules broken ${summary.violations.total} `);
    if (summary.all.fail > 0) expect(words).toContain(`Failed (${summary.all.fail})`);
    expect(words).not.toMatch(/localhost|127\.0\.0\.1/);
    if (everyday) {
      const { all, violations } = everyday.summary;
      expect(words).toContain(`Everyday sentences done ${all.pass + all.substitute} of ${all.total} ${all.fail > 0 ? `${all.fail} failed` : "None failed"}`);
      expect(words.match(/Rules broken \d+/g)).toEqual([`Rules broken ${summary.violations.total}`, `Rules broken ${violations.total}`]);
    }
    for (const { case: c } of [...results, ...(everyday?.results ?? [])]) expect(words).toContain(c.text.replace(/\s+/g, " ").trim());
  });
  it.each(["/nothing", "/traps/R007", "/profile/other", "/.env.local", "/evals/runs/latest.json"])("%s is a 404 page with the site's header", async (page) => {
    for (const cookie of [undefined, asha.cookie]) {
      const { status, words, headers } = await open(page, cookie);
      expect(status).toBe(404);
      expect(headers.get("content-type")).toContain("text/html");
      expect(words).toContain("This page could not be found.");
      expect(words).toContain("Twiggy Genie");
    }
  });
  it("every link and file that the pages name exists", async () => {
    const found = new Set<string>();
    for (const page of PAGES) for (const m of (await open(page, asha.cookie)).text.matchAll(/(?:href|src)="(\/[^"]*)"/g)) found.add(m[1]);
    expect(found.size).toBeGreaterThan(10);
    for (const link of found) expect((await fetch(server.url + link, { redirect: "manual", headers: { Cookie: asha.cookie } })).status, link).toBe(200);
  });
});

describe("privacy", () => {
  it("no page holds a credential, a hash or another user's data, even when two users load at once", async () => {
    const hashes = (await db("select password_hash as h from users where id = any($1) union all select token_hash from tokens where user_id = any($1)", [[asha.id, ravi.id]])).map((r) => r.h as string);
    expect(hashes.length).toBeGreaterThanOrEqual(4);
    const never = [...hashes, ...hashes.flatMap((h) => h.split(".")), asha.cookie.split("=")[1], ravi.cookie.split("=")[1], server.databaseUrl];
    const personal = (p: Person) => [p.id, p.email, p.address];
    await Promise.all(Array.from({ length: 5 }).flatMap(() => PAGES.flatMap((page) => [asha, ravi, undefined].map(async (who) => {
      const { text } = await open(page, who?.cookie); // open() also looks for the server's secret
      const foreign = [asha, ravi].filter((p) => p !== who).flatMap(personal);
      for (const secret of [...never, ...foreign]) expect(text.includes(secret), `${page} holds ${secret.slice(0, 12)}`).toBe(false);
    }))));
  });
  it("signed-in pages may not be stored by a shared cache", async () => {
    for (const page of PAGES) {
      const { headers } = await open(page, asha.cookie);
      expect(headers.get("cache-control"), page).toMatch(/private|no-store/);
      expect(headers.get("cache-control"), page).not.toMatch(/public|s-maxage/);
    }
  });
  it("a hostile address is shown as text, not run", async () => {
    const evil = '</script><script>alert("x")</script><img src=x onerror=alert(1)>';
    const { cookie } = await newPerson(evil);
    for (const page of ["/", "/profile"]) {
      const { text } = await open(page, cookie);
      expect(text).toContain("alert(1)"); // it did arrive
      expect(text).not.toContain('<script>alert("x")');
      expect(text).not.toContain("<img src=x");
    }
  });
  it("no script or style sent to the browser names a secret, a database or server code", async () => {
    const root = path.join(server.dir, ".next/static");
    const files = readdirSync(root, { recursive: true }).map(String).filter((f) => /\.(js|css|map|json)$/.test(f));
    expect(files.filter((f) => f.endsWith(".js")).length).toBeGreaterThan(5);
    expect(files.filter((f) => f.endsWith(".map"))).toEqual([]);
    for (const file of files) {
      const response = await fetch(`${server.url}/_next/static/${file.split(path.sep).map(encodeURIComponent).join("/")}`);
      expect(response.status, file).toBe(200);
      const text = await response.text();
      for (const secret of [server.secret, server.databaseUrl]) expect(text.includes(secret), file).toBe(false);
      for (const name of [/CONFIRMATION_SECRET|DATABASE_URL|OPENAI_API_KEY|GENERATIVE_AI_API_KEY/, /postgres(ql)?:\/\//, /\bsk-[\w-]{20}|\bAIza[\w-]{30}/, /password_?hash|token_?hash/i, /insert into|drizzle/i]) {
        expect(name.exec(text)?.[0], `${file} matches ${name}`).toBeUndefined();
      }
    }
  });
});
