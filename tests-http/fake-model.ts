import { createServer } from "node:http";
import type { Json } from "./helpers";

/* Stands in for OpenAI's Responses API, so no paid model is ever called. The provider reads OPENAI_BASE_URL. */

/** What the model says about a message that holds nothing. Written by hand after src/genie/reading.ts, so that a change of the shape is noticed here. */
export const READING = {
  eats: "unclear", harms: [] as object[], statements: [] as object[], language: "english", intent: "other", question: null as string | null, items: [] as object[],
  cuisine: null as string | null, restaurant: null as string | null, best: null, compared: null, pick: null,
};
export const item = (dish: string | null, extra: object = {}) => ({ change: "add", dish, quantity: null, replaces: null, ...extra });
export const statement = (quote: string, extra: object = {}) => ({ quote, kind: "food", whose: "user", direction: "states", value: "", allergens: [], ...extra });
/** An answer of the model that reads the message like this. */
export const reads = (extra: Partial<typeof READING> = {}) => ({ answer: { say: JSON.stringify({ ...READING, ...extra }) } });

export const FAKE_KEY = "sk-fake-key-of-the-http-suite";
type Item = { say: string } | { tool: string; input: object };
/** `answer`: a finished reply. `status`: an HTTP error. `hang`: no reply at all. */
export type Behaviour = { answer: Item } | { status: number; error: object } | { hang: true };

const usage = { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } };
const itemOf = (item: Item, n: number) => ("say" in item
  ? { type: "message", id: `msg_${n}`, role: "assistant", status: "completed", content: [{ type: "output_text", text: item.say, annotations: [] }] }
  : { type: "function_call", id: `fc_${n}`, call_id: `call_${n}`, name: item.tool, arguments: JSON.stringify(item.input), status: "completed" });

/** The events of a streamed reply that holds one item. */
function eventsOf(response: Json): object[] {
  const [item] = response.output;
  const at = { output_index: 0, item_id: item.id };
  const middle = item.type === "message"
    ? [{ type: "response.output_text.delta", ...at, content_index: 0, delta: item.content[0].text }]
    : [{ type: "response.function_call_arguments.delta", ...at, delta: item.arguments }, { type: "response.function_call_arguments.done", ...at, arguments: item.arguments }];
  return [
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: item.type === "message" ? { ...item, content: [] } : { ...item, arguments: "" } },
    ...middle, { type: "response.output_item.done", output_index: 0, item }, { type: "response.completed", response },
  ];
}

export async function startFakeModel() {
  const requests: Json[] = [];
  const fake = {
    requests,
    url: "",
    /** Decides from the request. Replaced by each test. */
    behave: (() => ({ answer: { say: "Hello." } })) as (body: Json) => Behaviour,
    stop: () => new Promise<void>((resolve) => { http.closeAllConnections(); http.close(() => resolve()); }),
  };
  const http = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const body = JSON.parse(text);
    requests.push(body);
    const behaviour = fake.behave(body);
    if ("hang" in behaviour) return;
    const json = (status: number, value: object) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if ("status" in behaviour) return json(behaviour.status, { error: behaviour.error });
    const reply = { id: `resp_${requests.length}`, object: "response", created_at: 1, model: body.model, status: "completed", output: [itemOf(behaviour.answer, requests.length)], usage };
    if (!body.stream) return json(200, reply);
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    eventsOf(reply).forEach((event, i) => response.write(`data: ${JSON.stringify({ ...event, sequence_number: i })}\n\n`));
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  fake.url = `http://127.0.0.1:${(http.address() as { port: number }).port}/v1`;
  return fake;
}
