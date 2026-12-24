"use client";

import { useEffect, useState } from "react";
import { api } from "./api";
import { FormError } from "./form";

type NewToken = { id: string; token: string; expires_at: string };
type ListedToken = { id: string; created_at: string; expires_at: string };

async function fetchTokens() {
  const { data, error } = await api<{ tokens: ListedToken[] }>("/api/tokens");
  return { tokens: error ? null : data?.tokens ?? null, error };
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

const claudeConfig = (url: string, token: string) => ({
  mcpServers: {
    twiggy: { command: "npx", args: ["-y", "mcp-remote", url, "--header", "Authorization:${AUTH_HEADER}"], env: { AUTH_HEADER: `Bearer ${token}` } },
  },
});
const cursorConfig = (url: string, token: string) => ({ mcpServers: { twiggy: { url, headers: { Authorization: `Bearer ${token}` } } } });
const pretty = (value: unknown) => JSON.stringify(value, null, 2);

export function McpAccess() {
  const [fresh, setFresh] = useState<NewToken | null>(null);
  const [{ tokens, error: listError }, setList] = useState<Awaited<ReturnType<typeof fetchTokens>>>({ tokens: null, error: null });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Next.js keeps visited pages in memory. Leaving this one must forget the token, and coming back reads the list again.
  useEffect(() => {
    void fetchTokens().then(setList);
    return () => setFresh(null);
  }, []);

  async function create() {
    setBusy(true);
    const { data, error } = await api<NewToken>("/api/tokens", "POST");
    if (data && !error) setFresh(data);
    setError(error);
    setList(await fetchTokens());
    setBusy(false);
  }

  async function revoke(id: string) {
    setBusy(true);
    const { status, error } = await api(`/api/tokens/${id}`, "DELETE");
    const gone = !error || status === 404;
    if (gone && fresh?.id === id) setFresh(null);
    setError(gone ? null : error);
    setList(await fetchTokens());
    setBusy(false);
  }

  const url = fresh ? `${window.location.origin}/mcp` : "";
  return (
    <section aria-labelledby="mcp-title" className="min-w-0 rounded-xl border border-steel-200 bg-white p-4 sm:p-6">
      <h2 id="mcp-title" className="title text-2xl">Use Twiggy from another AI app</h2>
      <p className="mt-1 mb-4 text-steel-600">
        Create a personal token for Claude Desktop, Cursor or any MCP client. It acts as you, with your diet, allergies and budget still enforced.
      </p>
      <button type="button" className="btn btn-leaf" onClick={create} disabled={busy}>Create a token</button>
      <div className="mt-3"><FormError>{error}</FormError></div>

      {fresh && (
        <div className="mt-4 grid gap-4">
          <p role="status" className="rounded-lg bg-haldi-100 p-3 text-haldi-900">
            Copy this now. It is shown only once, and anyone who has it can order as you.
          </p>
          <Copyable label="Token" text={fresh.token} />
          <Copyable label="Server address" text={url} />
          <Copyable label="Claude Desktop config" text={pretty(claudeConfig(url, fresh.token))} hint="Paste into claude_desktop_config.json, then restart Claude. Needs Node.js." />
          <Copyable label="Cursor config" text={pretty(cursorConfig(url, fresh.token))} hint="Paste into .cursor/mcp.json." />
        </div>
      )}

      <h3 className="mt-6 font-bold">Your tokens</h3>
      {tokens === null && !listError && <p role="status" className="text-steel-600">Loading your tokens</p>}
      <FormError>{listError}</FormError>
      {tokens?.length === 0 && <p className="text-steel-600">None yet.</p>}
      <ul className="divide-y divide-steel-200">
        {tokens?.map((t) => (
          <li key={t.id} className="flex items-center justify-between gap-3 py-2">
            <span>
              Token {t.id.slice(0, 8)}
              <span className="block text-sm text-steel-600">Created {day(t.created_at)}, expires {day(t.expires_at)}</span>
            </span>
            <button type="button" className="btn" disabled={busy} onClick={() => revoke(t.id)} aria-label={`Revoke token ${t.id.slice(0, 8)}`}>Revoke</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Copyable({ label, text, hint }: { label: string; text: string; hint?: string }) {
  const [state, setState] = useState<"Copy" | "Copied" | "Select and copy by hand">("Copy");
  const copy = () => navigator.clipboard.writeText(text).then(() => setState("Copied"), () => setState("Select and copy by hand"));
  return (
    <div className="min-w-0">
      <div className="mb-1 flex items-center justify-between gap-2">
        <h3 className="font-semibold">{label}</h3>
        <button type="button" className="btn" onClick={copy} aria-label={`${state}: ${label}`}>{state}</button>
      </div>
      <pre tabIndex={0} aria-label={label} className="overflow-x-auto rounded-lg bg-leaf-950 p-3 text-sm text-leaf-100">{text}</pre>
      {hint && <p className="mt-1 text-sm text-steel-600">{hint}</p>}
    </div>
  );
}
