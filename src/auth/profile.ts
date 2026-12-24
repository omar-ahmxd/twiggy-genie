import { z } from "zod";
import { CITY_CENTRES, MAX_RUPEES } from "../config";
import { text } from "../contracts";
import { allergensNamed, type Allergen } from "../core/allergens";
import { ALLERGENS, CITIES, DIETS } from "../db/schema";

/** An allergen we cannot map is an error. Ignoring it would silently put someone at risk. */
const allergen = z.string().transform((value, ctx): Allergen[] => {
  const found = allergensNamed(value);
  if (found) return found;
  ctx.addIssue({ code: "custom", message: `Unknown allergen "${value}". Supported: ${ALLERGENS.join(", ")}.` });
  return z.NEVER;
});
const allergenList = z.array(allergen).max(50).transform((lists) => lists.flat());

const DIET_WORDS: Record<string, string> = { vegetarian: "veg", nonvegetarian: "nonveg" };
const diet = z.string().transform((value) => {
  const word = value.trim().toLowerCase().replace(/[\s_-]/g, "");
  return DIET_WORDS[word] ?? word;
}).pipe(z.enum(DIETS));

const city = z.string().transform((value, ctx) => {
  const name = value.trim().toLowerCase();
  const found = CITIES.find((c) => c.toLowerCase() === (name === "bangalore" ? "bengaluru" : name));
  if (found) return found;
  ctx.addIssue({ code: "custom", message: `Unknown city "${value}". Supported: ${CITIES.join(", ")}.` });
  return z.NEVER;
});

const budget = z.union([z.number(), z.string().trim().regex(/^\d+(\.\d+)?$/, "Use a number of rupees.").transform(Number)])
  .pipe(z.number().min(1).max(MAX_RUPEES).transform(Math.floor)).nullable();

// Every schema below is strict: a misspelled "alergens" must be an error, never "no allergies".
const fields = {
  diet,
  allergens: allergenList.optional(),
  allergies: allergenList.optional(), // the same thing under its other common name
  city,
  budget: budget.optional(),
  address: text(300).trim().min(1).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
};
/** Test users only: null and "none" mean no allergies. A signup and a change of the profile must say it with an empty list. */
const orNone = z.preprocess((value) => {
  if (value === null) return [];
  return Array.isArray(value) ? value.filter((v) => !(typeof v === "string" && v.trim().toLowerCase() === "none")) : value;
}, allergenList.optional());
type Allergies = { allergens?: Allergen[]; allergies?: Allergen[] };
type Point = { lat?: number; lng?: number };

/** Undefined if neither key was sent. */
const joinAllergens = ({ allergens, allergies }: Allergies) =>
  (allergens || allergies) && [...new Set([...(allergens ?? []), ...(allergies ?? [])])];
const wholePoint = ({ lat, lng }: Point) => (lat === undefined) === (lng === undefined);
const HALF_POINT = { message: "Send lat and lng together.", path: ["lat"] };

type NewProfile = Allergies & Point & { diet: (typeof DIETS)[number]; city: (typeof CITIES)[number]; budget?: number | null; address?: string };

/** Without coordinates, distance is measured from the city's central point. */
function complete({ diet, city, budget, address, lat, lng, ...rest }: NewProfile) {
  const centre = CITY_CENTRES[city];
  return {
    diet, city, allergens: joinAllergens(rest) ?? [], budget: budget ?? null, address: address ?? centre.address,
    lat: lat ?? centre.lat, lng: lng ?? centre.lng,
  };
}

export const profileSchema = z.strictObject({ ...fields, allergens: orNone, allergies: orNone }).refine(wholePoint, HALF_POINT).transform(complete);
export type ProfileInput = z.output<typeof profileSchema>;

/** Every field is optional. One that is absent keeps its stored value. */
export const profileUpdateSchema = z.strictObject(fields).partial().refine(wholePoint, HALF_POINT)
  .transform(({ allergies, allergens, ...rest }) => ({ ...rest, allergens: joinAllergens({ allergens, allergies }) }));
export type ProfileUpdate = Partial<ProfileInput>;

/**
 * The columns to write. There is no geocoder, so an address that changes alone keeps the stored
 * point: it is in the same city, and distance only affects the ETA. A new city always moves the
 * point, and replaces an address that was not sent, because the old ones are in another city.
 */
export function applyUpdate(stored: Pick<ProfileInput, "city">, update: ProfileUpdate): ProfileUpdate {
  if (update.city === undefined || update.city === stored.city) return update;
  const { address, lat, lng } = CITY_CENTRES[update.city];
  return { ...update, address: update.address ?? address, lat: update.lat ?? lat, lng: update.lng ?? lng };
}

const credentials = {
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  password: z.string().min(8, "Use at least 8 characters.").max(200),
};
export const credentialsSchema = z.object(credentials);

/** A new account must state its allergies, even if the list is empty. */
export const signupSchema = z.strictObject({ ...credentials, ...fields })
  .refine((value) => value.allergens || value.allergies, { message: "Send allergens. Use [] for none.", path: ["allergens"] })
  .refine(wholePoint, HALF_POINT)
  .transform(({ email, password, ...profile }) => ({ email, password, profile: complete(profile) }));
