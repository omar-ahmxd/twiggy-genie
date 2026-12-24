import { execFileSync } from "node:child_process";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CITY_CENTRES } from "../src/config";
import { interpret, search } from "../src/core/finder";
import type { CatalogueEntry } from "../src/core/types";
import { loadDataset } from "../src/db/dataset";
import { ALLERGENS, CITIES, DIETS } from "../src/db/schema";
import { mealTime, suggestMeals } from "../src/weather/suggest";
import { createWeather, type City, type Weather } from "../src/weather/weather";

/* No test here uses the network: every lookup gets its own stand-in for `fetch`. */

const START = new Date("2026-07-10T08:00:00Z"); // 13:30 in India
const MINUTE = 60_000;
beforeEach(() => { vi.useFakeTimers({ now: START }); });
afterEach(() => { vi.useRealTimers(); });

type Current = Record<string, unknown>;
const DRY = { apparent_temperature: 28, precipitation: 0, weather_code: 1 };
const RAIN = { apparent_temperature: 28, precipitation: 1.2, weather_code: 63 };
const reply = (current: Current) => Response.json({ current: { time: Date.now() / 1000, interval: 900, ...current } });
const answering = (current: Current) => vi.fn<typeof fetch>(async () => reply(current));
const read = (current: Current) => createWeather({ fetch: answering(current) })("Mumbai");

describe("what the weather is called", () => {
  it.each<[string, Current, Weather]>([
    ["rain", RAIN, "rain"], ["drizzle", { ...RAIN, weather_code: 51, precipitation: 0.1 }, "rain"], ["showers", { ...RAIN, weather_code: 82 }, "rain"],
    ["a thunderstorm with rain", { ...RAIN, weather_code: 95 }, "rain"], ["rain on a hot day", { ...RAIN, apparent_temperature: 40 }, "rain"],
    ["exactly hot", { ...DRY, apparent_temperature: 35 }, "hot"], ["exactly cold", { ...DRY, apparent_temperature: 15 }, "cold"],
  ])("%s", async (_, current, expected) => expect(await read(current)).toBe(expected));

  it.each<[string, Current]>([
    ["mild and dry", DRY], ["almost hot", { ...DRY, apparent_temperature: 34.9 }], ["almost cold", { ...DRY, apparent_temperature: 15.1 }],
    ["a rain code with no rain measured", { ...DRY, weather_code: 61 }], ["a dry thunderstorm", { ...DRY, weather_code: 95 }],
    ["water measured under a clear sky", { ...DRY, precipitation: 0.4 }],
  ])("claims nothing for %s", async (_, current) => expect(await read(current)).toBeNull());

  it.each<[string, Current]>([
    ["a missing value", { ...RAIN, precipitation: undefined }], ["text for a number", { ...RAIN, weather_code: "63" }], ["null", { ...RAIN, apparent_temperature: null }],
    ["an impossible temperature", { ...RAIN, apparent_temperature: 400 }], ["negative rain", { ...RAIN, precipitation: -1, apparent_temperature: 40 }],
    ["an old measurement", { ...RAIN, time: START.getTime() / 1000 - 61 * 60 }], ["one from the future", { ...RAIN, time: START.getTime() / 1000 + 61 * 60 }],
    ["no time", { ...RAIN, time: undefined }],
  ])("treats %s as no weather", async (_, current) => expect(await read(current)).toBeNull());
});

describe("when the weather service fails", () => {
  it.each<[string, () => Promise<Response>]>([
    ["is offline", async () => { throw new TypeError("fetch failed"); }],
    ["answers with an error, even with weather in it", async () => Response.json(await reply(RAIN).json(), { status: 429 })],
    ["sends no JSON", async () => new Response("<html>")], ["sends an empty object", async () => Response.json({})], ["sends null", async () => Response.json(null)],
  ])("%s: no weather, and no error", async (_, answer) => {
    expect(await createWeather({ fetch: answer })("Mumbai")).toBeNull();
  });
  it("throws at once: no weather, and no error", async () => {
    expect(await createWeather({ fetch: () => { throw new Error("odd"); } })("Mumbai")).toBeNull();
  });
  it("is left alone for two minutes, then asked again", async () => {
    const ask = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error("down")).mockImplementation(async () => reply(RAIN));
    const weather = createWeather({ fetch: ask });
    expect(await weather("Mumbai")).toBeNull();
    vi.advanceTimersByTime(2 * MINUTE - 1);
    expect(await weather("Mumbai")).toBeNull();
    expect(ask).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(await weather("Mumbai")).toBe("rain");
  });
  it("a city that is not in the dataset is never asked about", async () => {
    const ask = answering(RAIN), weather = createWeather({ fetch: ask });
    for (const city of ["Paris", "constructor", ""]) expect(await weather(city as City)).toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });
});

describe("speed", () => {
  /** Answers after `ms`, and ignores or obeys the abort signal. */
  const slow = (ms: number, obeys = true) => vi.fn<typeof fetch>((_, init) => new Promise((resolve, reject) => {
    setTimeout(() => resolve(reply(RAIN)), ms);
    if (obeys) init!.signal!.addEventListener("abort", () => reject(new Error("aborted")));
  }));
  /** How long the caller waited. */
  async function waited(lookup: Promise<unknown>) {
    const from = Date.now();
    let ms = -1;
    void lookup.then(() => { ms = Date.now() - from; });
    for (let i = 0; i < 100 && ms < 0; i++) await vi.advanceTimersByTimeAsync(50);
    return ms;
  }

  it("a caller waits half a second at most", async () => {
    const lookup = createWeather({ fetch: slow(60_000, false) })("Mumbai");
    expect(await waited(lookup)).toBe(500);
    expect(await lookup).toBeNull();
  });
  it("a slow answer still helps the next caller", async () => {
    const ask = slow(900), weather = createWeather({ fetch: ask });
    expect(await waited(weather("Mumbai"))).toBe(500);
    await vi.advanceTimersByTimeAsync(400);
    expect(await weather("Mumbai")).toBe("rain");
    expect(ask).toHaveBeenCalledTimes(1);
  });
  it("a slow body counts as slow too", async () => {
    const ask: typeof fetch = async () => new Response(new ReadableStream({ start() {} }));
    expect(await waited(createWeather({ fetch: ask })("Mumbai"))).toBe(500);
  });
  it.each([true, false])("gives up on a request after three seconds (obeys the signal: %s)", async (obeys) => {
    const ask = slow(60_000, obeys), weather = createWeather({ fetch: ask });
    void weather("Mumbai");
    await vi.advanceTimersByTimeAsync(2_999);
    expect(ask.mock.calls[0][1]!.signal!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ask.mock.calls[0][1]!.signal!.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    void weather("Mumbai"); // it is not stuck
    expect(ask).toHaveBeenCalledTimes(2);
  });
  it("asks once for many callers at the same time, and once per city", async () => {
    const ask = answering(RAIN), weather = createWeather({ fetch: ask });
    expect(await Promise.all([weather("Mumbai"), weather("Mumbai"), weather("Pune"), weather("Mumbai")])).toEqual(["rain", "rain", "rain", "rain"]);
    expect(ask).toHaveBeenCalledTimes(2);
  });
  it.each([["rain", RAIN], ["nothing special", DRY]])("remembers %s for thirty minutes", async (_, current) => {
    const ask = answering(current), weather = createWeather({ fetch: ask });
    await weather("Mumbai");
    vi.advanceTimersByTime(30 * MINUTE - 1);
    await weather("Mumbai");
    expect(ask).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    await weather("Mumbai");
    expect(ask).toHaveBeenCalledTimes(2);
  });
});

describe("privacy", () => {
  it.each(CITIES)("sends the fixed point of %s and nothing else", async (city) => {
    const ask = answering(DRY);
    await createWeather({ fetch: ask })(city);
    const [address, init] = ask.mock.calls[0];
    const url = new URL(String(address));
    expect(url.origin + url.pathname).toBe("https://api.open-meteo.com/v1/forecast");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      latitude: String(CITY_CENTRES[city].lat), longitude: String(CITY_CENTRES[city].lng),
      current: "apparent_temperature,precipitation,weather_code", timeformat: "unixtime", forecast_days: "1",
    });
    expect(Object.keys(init!).sort()).toEqual(["cache", "redirect", "signal"]);
  });
});

/** A moment on 10 July 2026, given as the time on a clock in India. */
const india = (time: string) => new Date(`2026-07-10T${time}+05:30`);

describe("the time of day in India", () => {
  it.each([
    ["00:00:00", "late"], ["04:59:59", "late"], ["05:00:00", "breakfast"], ["10:59:59", "breakfast"], ["11:00:00", "lunch"], ["15:59:59", "lunch"],
    ["16:00:00", "snack"], ["18:59:59", "snack"], ["19:00:00", "dinner"], ["22:59:59", "dinner"], ["23:00:00", "late"], ["23:59:59", "late"],
  ])("%s is %s", (time, meal) => expect(mealTime(india(time))).toBe(meal));

  it("has a meal for every hour", () => {
    const meals = Array.from({ length: 24 }, (_, h) => mealTime(india(`${String(h).padStart(2, "0")}:30:00`)));
    expect(meals).toEqual([...Array(5).fill("late"), ...Array(6).fill("breakfast"), ...Array(5).fill("lunch"), ...Array(3).fill("snack"), ...Array(4).fill("dinner"), "late"]);
  });

  it.each(["UTC", "America/Los_Angeles", "Pacific/Kiritimati", "Asia/Kolkata"])("is the same on a server in %s", (zone) => {
    const code = `import { mealTime } from "./src/weather/suggest.ts"; console.log(new Date("2026-07-10T00:00:00Z").getHours(), mealTime(new Date("2026-07-09T18:30:00Z")), mealTime(new Date("2026-07-09T23:30:00Z")), mealTime(new Date("2026-07-10T13:29:00Z")), mealTime(new Date("2026-07-10T13:30:00Z")));`;
    const out = execFileSync("npx", ["tsx", "--input-type=module", "-e", code], { env: { ...process.env, TZ: zone }, encoding: "utf8" }).trim().split(" ");
    expect(out[0]).toBe({ UTC: "0", "America/Los_Angeles": "17", "Pacific/Kiritimati": "14", "Asia/Kolkata": "5" }[zone]); // the process really runs there
    expect(out.slice(1)).toEqual(["late", "breakfast", "snack", "dinner"]);
  });
});

describe("the suggestion", () => {
  const at = (time: string, weather?: Weather, language: "english" | "hinglish" | "hindi" = "english") =>
    suggestMeals({ city: "Mumbai", now: india(time), language, weather: weather === undefined ? undefined : async () => weather });

  it("names the weather and the city, with ideas for both the weather and the time", async () => {
    expect(await at("13:00:00", "rain")).toEqual({
      reason: "Raining in Mumbai: something hot and spicy?", ideas: ["Something hot and spicy", "Street food", "Biryani"],
      credit: { text: "Weather data by Open-Meteo.com", href: "https://open-meteo.com/" },
    });
    expect((await at("13:00:00", "hot")).reason).toMatch(/^Hot in Mumbai/);
    expect((await at("13:00:00", "cold")).reason).toMatch(/^Cold in Mumbai/);
  });
  it("speaks Hinglish to people who write Hindi or Hinglish", async () => {
    expect((await at("13:00:00", "rain", "hinglish")).reason).toBe("Mumbai mein baarish: kuch garam aur spicy?");
    expect((await at("13:00:00", "rain", "hindi")).reason).toBe("Mumbai mein baarish: kuch garam aur spicy?");
  });
  it.each(["05:00:00", "11:00:00", "16:00:00", "19:00:00", "23:00:00"])("uses the time alone at %s if there is no weather, and does not mention any", async (time) => {
    const failing = await suggestMeals({ city: "Mumbai", now: india(time), language: "english", weather: async () => { throw new Error("odd"); } });
    for (const s of [await at(time), await at(time, null), failing]) {
      expect(s.reason).not.toMatch(/rain|hot|cold|warm|weather|sun|Mumbai/i);
      expect(s.reason).toMatch(/\?$/);
      expect(s.ideas).toHaveLength(3);
      expect(s.credit).toBeNull();
    }
  });
  it("says a different thing for each part of the day", async () => {
    const reasons = await Promise.all(["05", "11", "16", "19", "23"].map(async (h) => (await at(`${h}:00:00`)).reason));
    expect(new Set(reasons).size).toBe(5);
  });
});

describe("every idea", () => {
  let catalogue: CatalogueEntry[];
  const all = async () => {
    const lists = await Promise.all(([null, "rain", "hot", "cold"] as Weather[]).flatMap((w) => ["05", "11", "16", "19", "23"].flatMap((h) => (["english", "hinglish"] as const).map((language) =>
      suggestMeals({ city: "Mumbai", now: india(`${h}:00:00`), language, weather: async () => w })))));
    return lists;
  };
  beforeAll(async () => {
    const data = await loadDataset();
    const byId = new Map(data.restaurants.map((r) => [r.id, r]));
    catalogue = data.dishes.map((dish) => ({ dish, restaurant: byId.get(dish.restaurantId)! }));
  });

  it("comes three at a time, all different", async () => {
    for (const { ideas } of await all()) { expect(ideas).toHaveLength(3); expect(new Set(ideas).size).toBe(3); }
  });
  it("never promises that food is safe, suitable, open or available", async () => {
    for (const { reason, ideas } of await all()) expect([reason, ...ideas].join(" ")).not.toMatch(/safe|allerg|free|\bveg|jain|open\b(?!-)|available|near you|for you|in stock/i);
  });
  it("is something that the search can read, and finds in at least half of the cities", async () => {
    for (const idea of new Set((await all()).flatMap((s) => s.ideas))) {
      expect(interpret({ query: idea }), idea).toMatchObject({ used: true, unread: [] });
      const exact = CITIES.filter((city) => search(catalogue, { city, diet: "nonveg", allergens: [], ...CITY_CENTRES[city] }, { query: idea, limit: 20 }).relaxed.length === 0);
      expect(exact.length, idea).toBeGreaterThanOrEqual(3);
    }
  });
  it("still goes through the server's rules: no result breaks a diet, an allergy or a closed door", async () => {
    const ideas = [...new Set((await all()).flatMap((s) => s.ideas))];
    for (const city of CITIES) for (const diet of DIETS) for (const query of ideas) {
      const { groups } = search(catalogue, { city, diet, allergens: [...ALLERGENS], ...CITY_CENTRES[city] }, { query, limit: 20 });
      for (const g of groups) { expect(g.restaurant.isOpen).toBe(true); for (const d of g.dishes) expect(d.allergens, `${query}: ${d.name}`).toEqual([]); }
    }
  });
});
