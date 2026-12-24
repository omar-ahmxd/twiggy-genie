import { TRAVEL_KMH } from "../config";
import type { Point } from "./types";

const EARTH_DIAMETER_KM = 12742;
const radians = (degrees: number) => (degrees * Math.PI) / 180;

export function haversineKm(a: Point, b: Point): number {
  const h =
    Math.sin(radians(b.lat - a.lat) / 2) ** 2 +
    Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(radians(b.lng - a.lng) / 2) ** 2;
  return EARTH_DIAMETER_KM * Math.asin(Math.sqrt(h));
}

export function etaMinutes(prepMinutes: number, from: Point, to: Point): number {
  return prepMinutes + Math.ceil((haversineKm(from, to) / TRAVEL_KMH) * 60);
}
