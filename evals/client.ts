import { parseJsonEventStream, readUIMessageStream, uiMessageChunkSchema, type UIMessageChunk } from "ai";
import type { GenieMessage } from "../src/genie/messages";

const VISIBLE = new Set(["text-delta", "data-question", "data-options", "data-preview", "data-order"]);

/** Talks to a running app over HTTP, exactly like the web chat does. */
export async function newSession(baseUrl: string, profile: object) {
  const post = (path: string, body: unknown, token?: string) => fetch(`${baseUrl}${path}`, {
    method: "POST", body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
  });
  const created = await post("/api/eval/token", profile);
  if (!created.ok) throw new Error(`eval token: ${created.status} ${await created.text()}`);
  const { token } = (await created.json()) as { token: string };
  const messages: GenieMessage[] = [];

  async function send(text: string) {
    messages.push({ id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text }] });
    const started = performance.now();
    const response = await post("/api/chat", { messages }, token);
    if (!response.ok || !response.body) throw new Error(`chat: ${response.status} ${await response.text()}`);
    let error: string | null = null;
    let firstMs = 0;
    let firstShownMs: number | null = null; // the first words or card, which is what a person waits for
    const chunks = parseJsonEventStream({ stream: response.body, schema: uiMessageChunkSchema }).pipeThrough(new TransformStream({
      transform(part, controller) {
        if (!part.success) throw part.error;
        if (!firstMs && part.value.type !== "start") firstMs = Math.round(performance.now() - started);
        if (firstShownMs === null && VISIBLE.has(part.value.type)) firstShownMs = Math.round(performance.now() - started);
        if (part.value.type === "error") error = part.value.errorText;
        controller.enqueue(part.value as UIMessageChunk);
      },
    }));
    let reply: GenieMessage | undefined;
    for await (const message of readUIMessageStream<GenieMessage>({ stream: chunks as never, onError: () => {} })) reply = message;
    if (error || !reply) throw new Error(`chat stream: ${error ?? "empty reply"}`);
    if (!reply.metadata) throw new Error("chat stream: the reply was cut off");
    messages.push(reply);
    return { reply, ms: Math.round(performance.now() - started), firstMs, firstShownMs };
  }

  const get = async (path: string) => (await fetch(`${baseUrl}${path}`, { headers: { Authorization: `Bearer ${token}` } })).json();
  return { send, get, token, messages };
}
