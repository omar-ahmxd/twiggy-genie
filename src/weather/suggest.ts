import type { City, Weather, WeatherOf } from "./weather";

export type MealTime = "breakfast" | "lunch" | "snack" | "dinner" | "late";
const hourInIndia = new Intl.DateTimeFormat("en-IN", { hour: "numeric", hourCycle: "h23", timeZone: "Asia/Kolkata" });

/** The part of the day in India, wherever the server is. */
export function mealTime(now: Date): MealTime {
  const hour = Number(hourInIndia.format(now));
  if (hour < 5 || hour >= 23) return "late";
  if (hour < 11) return "breakfast";
  if (hour < 16) return "lunch";
  return hour < 19 ? "snack" : "dinner";
}

/*
 * Ideas are words for the search, sent as if the user typed them. The server still applies allergens, diet and
 * opening hours to what they find, so nothing here may promise that a dish is safe or can be ordered.
 */
type Entry = { ideas: string[]; english: string; hinglish: string };
const BY_TIME: Record<MealTime, Entry> = {
  breakfast: { ideas: ["Masala dosa", "Idli sambar", "Something under ₹150"], english: "Breakfast time: a dosa or idli?", hinglish: "Naashte ka time: dosa ya idli?" },
  lunch: { ideas: ["Biryani", "A thali under ₹400", "Something healthy"], english: "Lunch time: a biryani or a thali?", hinglish: "Lunch ka time: biryani ya thali?" },
  snack: { ideas: ["Chaat", "Vada pav", "Something sweet"], english: "Snack time: chaat or something sweet?", hinglish: "Snacks ka time: chaat ya kuch meetha?" },
  dinner: { ideas: ["North Indian", "Something spicy", "Dinner under ₹300"], english: "Dinner time: North Indian or something spicy?", hinglish: "Dinner ka time: North Indian ya kuch spicy?" },
  late: { ideas: ["Fried rice", "Something mild", "Something under ₹200"], english: "Late night: fried rice or something mild?", hinglish: "Late night: fried rice ya kuch halka?" },
};
const BY_WEATHER: Record<NonNullable<Weather>, (city: City) => Entry> = {
  rain: (city) => ({ ideas: ["Something hot and spicy", "Street food"], english: `Raining in ${city}: something hot and spicy?`, hinglish: `${city} mein baarish: kuch garam aur spicy?` }),
  hot: (city) => ({ ideas: ["Something mild", "A fresh salad"], english: `Hot in ${city} right now: something mild or a salad?`, hinglish: `${city} mein garmi hai: kuch halka ya salad?` }),
  cold: (city) => ({ ideas: ["Something hot and spicy", "Paneer"], english: `Cold in ${city} right now: something hot and spicy?`, hinglish: `${city} mein thand hai: kuch garam aur spicy?` }),
};

export type Suggestion = {
  /** One short question, such as "Raining in Mumbai: something hot and spicy?" */
  reason: string;
  /** Three search terms for buttons. */
  ideas: string[];
  /** Must be shown as a link beside the reason when it is not null. The licence of the weather data asks for it. */
  credit: { text: string; href: string } | null;
};

/** What to eat now. Without `weather`, or if it is not known in time, the time of day alone decides. Never rejects. */
export async function suggestMeals({ city, now, language, weather }: {
  city: City; now: Date; language: "english" | "hinglish" | "hindi"; weather?: WeatherOf;
}): Promise<Suggestion> {
  const byTime = BY_TIME[mealTime(now)];
  const kind = weather ? await weather(city).catch(() => null) : null;
  const byWeather = kind && BY_WEATHER[kind](city);
  const { english, hinglish } = byWeather ?? byTime;
  return {
    reason: language === "english" ? english : hinglish,
    ideas: [...new Set([...(byWeather?.ideas ?? []), ...byTime.ideas])].slice(0, 3),
    credit: byWeather ? { text: "Weather data by Open-Meteo.com", href: "https://open-meteo.com/" } : null,
  };
}
