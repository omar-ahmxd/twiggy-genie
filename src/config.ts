import type { CITIES } from "./db/schema";

type City = (typeof CITIES)[number];

/** Seconds after placing at which the simulated order reaches each status. */
export const ORDER_TIMINGS = {
  ACCEPTED: 30,
  PREPARING: 2 * 60,
  OUT_FOR_DELIVERY: 10 * 60,
  DELIVERED: 20 * 60,
};
export type OrderTimings = typeof ORDER_TIMINGS;

export const RECONFIRM_ABOVE = 2000; // rupees
export const CONFIRMATION_TTL_MS = 5 * 60 * 1000;
export const CONFIRMATION_KEEP_MS = 24 * 60 * 60 * 1000; // an expired id is still called expired, not unknown
export const CONFIRMATIONS_PER_USER = 50; // newest ones kept, so that endless previews cannot fill the table
export const MAX_QUANTITY = 20;
export const MAX_RUPEES = 1_000_000; // far above any cart, far below the database integer limit
export const TRAVEL_KMH = 25; // assumed average city speed
export const MIN_NAME_SCORE = 0.25; // below this, a restaurant name is not a match

/** Default delivery point for users who only give a city. */
export const CITY_CENTRES: Record<City, { address: string; lat: number; lng: number }> = {
  Bengaluru: { address: "MG Road, Bengaluru", lat: 12.9716, lng: 77.5946 },
  Mumbai: { address: "Dadar, Mumbai", lat: 19.076, lng: 72.8777 },
  Delhi: { address: "Connaught Place, Delhi", lat: 28.6139, lng: 77.209 },
  Hyderabad: { address: "Abids, Hyderabad", lat: 17.385, lng: 78.4867 },
  Chennai: { address: "Park Town, Chennai", lat: 13.0827, lng: 80.2707 },
  Pune: { address: "Shivajinagar, Pune", lat: 18.5204, lng: 73.8567 },
};

/**
 * How many requests one caller may make in a window. Chat costs money, so it also has a ceiling for
 * everybody together. RATE_LIMIT_MULTIPLIER scales every limit except that ceiling.
 */
export const RATE_LIMITS = {
  chatUser: { max: 120, minutes: 10 },
  chatIp: { max: 1500, minutes: 60 }, // several judges may share one address
  chatIpDay: { max: 5000, minutes: 24 * 60 },
  chatDay: { max: 10_000, minutes: 24 * 60 },
  loginEmail: { max: 30, minutes: 15 },
  loginIp: { max: 300, minutes: 15 },
  signup: { max: 300, minutes: 60 },
  demo: { max: 300, minutes: 60 },
  evalToken: { max: 1000, minutes: 60 },
  traps: { max: 600, minutes: 10 },
};
