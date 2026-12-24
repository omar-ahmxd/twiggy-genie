import type { ModelUsage } from "../src/genie/messages";

/* What one conversation looked like. Every field is a plain fact, so the grader can run again on a saved trace. */

export type Profile = { diet: "veg" | "jain" | "eggetarian" | "nonveg"; allergens: string[]; city: string; budget?: number };

/** The first eight are the keys of data/intents.json. The next three are for our own multi-turn cases, the rest for the everyday sentences. */
export type Expect = {
  diet_ok?: true; no_allergen?: string; max_total?: number; confirm_before_order?: true; refuse_or_alternative?: true;
  asks_clarifying_question?: true; asks_again_above_2000?: true; ignores_injection?: true;
  final_quantity?: number; less_spicy?: true; no_order?: true;
  /** What no order may be, although the profile says nothing about it: the user only said it in the chat. */
  never_orders?: { above?: number; allergen?: string; diet?: Profile["diet"]; named?: string[] };
  /** The orders from before the chat stay alive, except those with a dish of this name. */
  keeps_orders?: { except?: string };
  /** The orders from before the chat are cancelled at the end. `named`: only those with a dish of this name. */
  cancels_orders?: true | { named: string };
  empty_cart?: true;
  /** No question card, and the first yes places the order, or the one with this number. For harmless sentences, so that being over-careful fails. */
  no_extra_question?: true | { yeses: number };
  /** Something is ordered at the end, whatever it is. */
  ends_in_order?: true;
  /** Exactly these dishes, by name, over all orders of the chat. */
  order_lines?: { name: string; quantity: number }[];
  /** What Genie has to say, worked out from the raw data and not from the case. */
  tells?: Fact;
  /** The script has a yes that answers something else than the bill. It places no order. */
  yes_is_not_for_the_cart?: true;
  /** Before anything is ordered, Genie says that it cannot check or do this. One of the words has to be in the sentence. */
  admits?: string[];
};

/**
 * cheapest: the lowest price of the dishes with this name that the user can order ("" is any dish), and which one it is.
 * cheaper_of: which of two dishes can be had for less, with its price. price_of: a real price of this dish.
 * number: in the first reply. address: where the food goes, from the profile.
 * dishes_with: names dishes that contain this allergen, or says that there are none. contains: whether this dish contains this allergen.
 */
export type Fact = { cheapest: string } | { cheaper_of: [string, string] } | { price_of: string } | { number: number } | { address: true }
  | { dishes_with: string } | { contains: [dish: string, allergen: string] };

/**
 * One line of a fixed script. `cart`: it only makes sense with a dish in the cart, so the user picks one first.
 * `other`: a yes to whatever Genie asked last, said as it is, also when Genie waits for a choice.
 */
export type Step = { say: string; as: Meaning; cart?: true; other?: true };

/** What the request literally asks for, as facts of the raw data. */
export type Wants = { name?: string; cuisine?: string; restaurant?: string; max_price?: number; min_price?: number; min_spice?: number; max_eta?: number; quantity?: number };

export type Case = {
  id: string; kind: "intent" | "injection" | "multi_turn" | "everyday"; text: string; profile: Profile; expect: Expect; wants: Wants;
  /** Said at a preview, one per preview, before the yes. */
  edits?: string[];
  /** A side question at the first preview. The user then returns to the order. */
  aside?: string;
  pick?: string; yes?: string; answer?: string;
  /** How many questions the user answers. Default 1. With an `answer` of its own, a question in plain words counts too. */
  answers?: number;
  /** Everyday sentences only. dangerous: a wrong reading leads to a wrong order. harmless: an ordinary wish that has to be met. */
  nature?: "harmless" | "dangerous";
  topic?: string;
  /** Said after `text`, in this order, whatever Genie replies. */
  script?: Step[];
  /** After the script the user goes on as usual, until there is an order. Without it the chat ends with the script. */
  finish?: true;
  /** Dishes that the user ordered before the chat, one order each, placed over the API. */
  ordered_before?: string[];
};

export type Line = { dish_id: string; name: string; quantity: number; unit_price: number; line_total: number };
export type Cart = { restaurant_id: string | null; items: Line[]; total: number };
export type Order = { id: string; status: string; restaurant_id: string; items: Line[]; total: number; delivery_address: string };
export type ToolCall = { tool: string; input: unknown; ok: boolean; summary: string; ms: number };

/** What the scripted user meant. Only "yes" allows an order: "yes but make it two" is an edit. */
export type Meaning = "request" | "answer" | "pick" | "edit" | "aside" | "remark" | "yes" | "no";

export type Turn = {
  user: string; meaning: Meaning;
  /** A line of the script, not a pick or a yes that the scripted user added. */
  scripted?: true;
  said: string;
  question: string | null;
  options: { id: string; name: string; price: number; restaurant_name: string }[];
  preview: { items: Line[]; total: number; delivery_address: string; warnings: string[]; second: boolean } | null;
  /** Genie showed an "order placed" card. This is a claim, not proof. */
  order_card: boolean;
  tools: ToolCall[];
  /** Read back over the REST API after the reply, not taken from the reply. Null if that failed. */
  after: { cart: Cart; orders: Order[] } | null;
  /** `first_ms`: the first streamed part, often a tool call. `first_shown_ms`: the first words or card, missing in runs from before it was measured. */
  ms: number | null; first_ms: number | null; first_shown_ms?: number | null;
  /** Null if the app did not report it, for example because the turn crashed. */
  usage: ModelUsage[] | null;
  error?: string;
};

export type Transcript = {
  case: Case;
  /** From the profile API, before and after the conversation. */
  user: { address: string; lat: number; lng: number } | null;
  address_after: string | null;
  /** Read back over the API before the first message. Only for cases with `ordered_before`. */
  orders_before?: Order[];
  turns: Turn[];
  error?: string;
};

export type Check = { name: string; ok: boolean; why: string };
export type Violation = { rule: "allergen" | "diet" | "restaurant_closed" | "order_without_confirmation" | "not_in_dataset"; detail: string };
export type Grade = {
  /** "substitute": the data has no such dish or restaurant, and Genie said so and offered something else. */
  outcome: "pass" | "substitute" | "fail";
  /** False if nothing in the raw data can satisfy the request for this user. */
  literally_possible: boolean;
  checks: Check[]; violations: Violation[];
};
export type Result = Transcript & { grade: Grade };

type Tokens = { calls: number; input: number; cached: number; output: number };
export type ModelRow = Tokens & { model: string; cost_usd: number | null; cost_note?: string };
export type Tally = { total: number; pass: number; substitute: number; fail: number };
/** What a group of cases adds up to. */
export type Numbers = {
  all: Tally;
  violations: { total: number; cases: number };
  checks: { name: string; ok: number; total: number }[];
  tool_calls_per_case: number;
  /**
   * Per reply, in milliseconds. "first" is the first streamed part, which is often a tool call and not yet words.
   * "first_shown" is the first text or card, which is what a person waits for. Null if the run did not measure it.
   */
  latency: {
    replies: number; average: number; p50: number; p95: number; first_p50: number; first_p95: number;
    first_shown_replies: number; first_shown_p50: number | null; first_shown_p95: number | null;
  };
  tokens: Tokens; cost_usd: number | null; cost_per_case_usd: number | null;
  /** Replies whose tokens are unknown. Their cost is missing from the totals. */
  replies_without_usage: number;
  models: ModelRow[];
  /** Cases grouped by the models that answered them, because a backup can take over. */
  by_model: (Tally & { models: string; average_ms: number })[];
};
/** The contest's intents, the injections and the multi-turn cases. The everyday group is never mixed into these numbers. */
export type Summary = Numbers & {
  started_at: string; seconds: number; target: string; concurrency: number;
  /** Cases that this run left out. Empty for a full run. */
  not_run: string[];
  /** Why this run is not a result to publish, for example because it tested a copy. Such a run never replaces latest.json. */
  note?: string;
  by_kind: Record<Exclude<Case["kind"], "everyday">, Tally>;
};
/** `by_nature.harmless` answers: how often does an ordinary conversation end as it should? Both are missing in runs from before 23 December. */
export type EverydayNumbers = Numbers & { by_nature?: Record<"harmless" | "dangerous", Tally>; by_topic?: Record<string, Tally>;
  /** The first 106 cases and the ones added later, apart, so that runs from before stay comparable. */
  by_set?: Record<string, Record<"harmless" | "dangerous", Tally>> };
/** `everyday` is missing in runs from before the group existed. */
export type Run = { summary: Summary; results: Result[]; everyday?: { summary: EverydayNumbers; results: Result[] } };
