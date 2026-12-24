import { z } from "zod";
import { CITY_CENTRES } from "../config";

export type City = keyof typeof CITY_CENTRES;
/** Only weather that changes what people like to eat. Null: nothing special, or not known. */
export type Weather = "rain" | "hot" | "cold" | null;
export type WeatherOf = (city: City) => Promise<Weather>;

const MINUTE = 60_000;
const WAIT_MS = 500; // the longest that a caller waits
const GIVE_UP_MS = 3_000; // a slow answer is still kept for the next caller
const KEEP_MS = 30 * MINUTE;
const RETRY_MS = 2 * MINUTE; // after a failure, so that a broken service does not slow down every message
const HOT = 35, COLD = 15; // °C, as it feels
/** WMO codes for drizzle, rain, showers and thunderstorms. The Indian cities here have no snow. */
const isRainCode = (code: number) => (code >= 51 && code <= 67) || (code >= 80 && code <= 82) || (code >= 95 && code <= 99);

const answerSchema = z.object({
  current: z.object({
    time: z.number(), // unix seconds
    apparent_temperature: z.number().min(-40).max(65),
    precipitation: z.number().min(0),
    weather_code: z.number().int(),
  }),
});

function read(answer: unknown): Weather {
  const { current } = answerSchema.parse(answer);
  if (Math.abs(Date.now() - current.time * 1000) > 60 * MINUTE) throw new Error("The measurement is not from now");
  // "Raining" needs both signs. A thunderstorm can be dry, and a code can be about the area around the city.
  if (isRainCode(current.weather_code) && current.precipitation > 0) return "rain";
  if (current.apparent_temperature >= HOT) return "hot";
  return current.apparent_temperature <= COLD ? "cold" : null;
}

/** Open-Meteo gets the fixed centre of the city, and nothing about the user. */
function addressFor(city: City) {
  const { lat, lng } = CITY_CENTRES[city];
  const query = new URLSearchParams({
    latitude: String(lat), longitude: String(lng), current: "apparent_temperature,precipitation,weather_code", timeformat: "unixtime", forecast_days: "1",
  });
  return `https://api.open-meteo.com/v1/forecast?${query}`;
}

const after = <T>(ms: number, run: () => T) => {
  let timer: ReturnType<typeof setTimeout>;
  const done = new Promise<T>((resolve, reject) => { timer = setTimeout(() => { try { resolve(run()); } catch (error) { reject(error); } }, ms); });
  return { done, clear: () => clearTimeout(timer) };
};

/** Never rejects, never takes longer than WAIT_MS, and asks once per city at a time. */
export function createWeather({ fetch }: { fetch: typeof globalThis.fetch }): WeatherOf {
  const known = new Map<City, { weather: Weather; until: number }>();
  const asking = new Map<City, Promise<Weather>>();

  async function ask(city: City): Promise<Weather> {
    const abort = new AbortController();
    const limit = after(GIVE_UP_MS, (): never => { abort.abort(); throw new Error("too slow"); });
    const download = async () => {
      const response = await fetch(addressFor(city), { signal: abort.signal, cache: "no-store", redirect: "error" });
      if (!response.ok) throw new Error(`status ${response.status}`);
      return read(await response.json());
    };
    let weather: Weather = null, keep = RETRY_MS;
    try {
      weather = await Promise.race([download(), limit.done]);
      keep = KEEP_MS;
    } catch (error) {
      console.warn(`Weather for ${city} is not known: ${error instanceof Error ? error.message : "error"}`);
    } finally {
      limit.clear();
    }
    known.set(city, { weather, until: Date.now() + keep });
    asking.delete(city);
    return weather;
  }

  return async (city) => {
    if (!Object.hasOwn(CITY_CENTRES, city)) return null;
    const last = known.get(city);
    if (last && Date.now() < last.until) return last.weather;
    let answer = asking.get(city);
    if (!answer) asking.set(city, answer = ask(city));
    const limit = after(WAIT_MS, () => null);
    try {
      return await Promise.race([answer, limit.done]);
    } finally {
      limit.clear();
    }
  };
}

/** The one for the app. Tests make their own, so that they never use the network. */
export const currentWeather: WeatherOf = createWeather({ fetch: (...request) => globalThis.fetch(...request) });
