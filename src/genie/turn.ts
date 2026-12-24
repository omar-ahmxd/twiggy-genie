import type { LanguageModel, UIMessageStreamWriter } from "ai";
import type { Commerce } from "../commerce/service";
import type { User } from "../core/types";
import type { WeatherOf } from "../weather/weather";
import { suggestMeals } from "../weather/suggest";
import type { Basket } from "./basket";
import { textOf, type GenieData, type GenieMessage, type Preview } from "./messages";
import { phrases } from "./phrases";
import type { Language, Request } from "./reading";
import type { CallTool } from "./toolbox";

export type PastOrder = Awaited<ReturnType<Commerce["recentOrders"]>>[number];

export type Turn = {
  user: User;
  messages: GenieMessage[];
  model: LanguageModel;
  call: CallTool;
  /** Newest first, with cancelled ones, for names and the latest order. */
  pastOrders: PastOrder[];
  /** Without cancelled ones. Only asked for when the user wants their usual. */
  usualOrders: () => Promise<PastOrder[]>;
  write: UIMessageStreamWriter<GenieMessage>["write"];
  /** Seals the record of wishes that travels through the browser. */
  secret: string;
  /** Without it the time of day alone gives the ideas, so tests never use the network. */
  weather?: WeatherOf;
  signal?: AbortSignal;
  now?: Date;
};

/** One turn at work: what it was given, what the last reply left open, and how it speaks. */
export type Desk = Turn & {
  basket: Basket; text: string; language: Language; now: Date;
  /** Cards of the message directly before. Only they can be answered. */
  bill: Preview | null; asked: GenieData["question"] | null; offer: GenieData["options"] | null;
  /** What the user is looking for, also from earlier messages. */
  request: Request | null;
  /** True once this reply asks something: by a question, by cards or in words. Then it shows no bill, so that a yes has one meaning. */
  isAsking: () => boolean;
  say: (sentence: string) => void;
  ask: (question: GenieData["question"]) => void;
  /** Writes the record into the reply. */
  save: () => void;
};

/** The same words twice in a row help nobody. */
export function vary(d: Pick<Desk, "messages">, first: string, second: string): string {
  const last = d.messages.findLast((m) => m.role === "assistant");
  return last && textOf(last).includes(first) ? second : first;
}

export async function askWhatToEat(d: Desk, about: Parameters<typeof phrases.question>[0], quantity: number | null = null) {
  const { reason, ideas, credit } = await suggestMeals({ city: d.user.city, now: d.now, language: d.language, weather: d.weather });
  d.ask({ text: `${phrases.question(about, d.language)} ${reason}`, chips: ideas, ...(credit && { credit }), ...(quantity !== null && { quantity }) });
}
