"use client";

import { useState } from "react";
import { CITY_CENTRES } from "@/config";
import { haversineKm } from "@/core/eta";
import type { FieldErrors } from "./api";
import { Choice, TextField } from "./form";
import { ALLERGEN_LABELS, DIET_LABELS, keysOf, type Profile } from "./labels";

/** What the form holds. `point` is set only if the user shared a location. */
export type ProfileDraft = Pick<Profile, "diet" | "allergens" | "city"> & {
  budget: string; address: string; point: { lat: number; lng: number } | null;
};

export const NEW_PROFILE: ProfileDraft = { diet: "veg", allergens: [], city: "Bengaluru", budget: "500", address: "", point: null };

export function draftFrom({ diet, allergens, city, budget, address, lat, lng }: Profile): ProfileDraft {
  const centre = CITY_CENTRES[city];
  const atCentre = lat === centre.lat && lng === centre.lng;
  return { diet, allergens, city, budget: budget === null ? "" : String(budget), address, point: atCentre ? null : { lat, lng } };
}

/** An empty address or a missing point is left out, and the server then uses the city centre. */
export const toProfile = ({ diet, allergens, city, budget, address, point }: ProfileDraft) => ({
  diet, allergens, city, budget: budget.trim() === "" ? null : Number(budget), address: address.trim() || undefined, ...point,
});

type Props = { value: ProfileDraft; onChange: (value: ProfileDraft) => void; errors: FieldErrors };

export function ProfileFields({ value, onChange, errors }: Props) {
  const set = (change: Partial<ProfileDraft>) => onChange({ ...value, ...change });

  const toggle = (allergen: Profile["allergens"][number]) => set({
    allergens: value.allergens.includes(allergen) ? value.allergens.filter((a) => a !== allergen) : [...value.allergens, allergen],
  });

  /** A point or a default address from the old city would be wrong in the new one. */
  const changeCity = (city: Profile["city"]) => set({
    city, point: null, address: value.address === CITY_CENTRES[value.city].address ? "" : value.address,
  });

  return (
    <>
      <fieldset>
        <legend className="mb-1 font-semibold">Diet</legend>
        <div className="flex flex-wrap gap-2">
          {keysOf(DIET_LABELS).map((diet) => (
            <Choice key={diet} type="radio" name="diet" checked={value.diet === diet} onChange={() => set({ diet })}>{DIET_LABELS[diet]}</Choice>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="mb-1 font-semibold">Allergies</legend>
        <div className="flex flex-wrap gap-2">
          {keysOf(ALLERGEN_LABELS).map((allergen) => (
            <Choice key={allergen} type="checkbox" name="allergens" checked={value.allergens.includes(allergen)} onChange={() => toggle(allergen)}>
              {ALLERGEN_LABELS[allergen]}
            </Choice>
          ))}
        </div>
        {errors.allergens && <p className="mt-1 text-sm text-mirch">{errors.allergens}</p>}
      </fieldset>
      <TextField
        label="Budget per order, in ₹" type="number" inputMode="numeric" min={1} max={1000000} step={1}
        value={value.budget} onChange={(e) => set({ budget: e.target.value })} error={errors.budget}
        hint="Going over it needs a second yes. Leave empty for no budget."
      />
      <div>
        <label htmlFor="city" className="mb-1 block font-semibold">City</label>
        <select id="city" className="field" value={value.city} onChange={(e) => changeCity(e.target.value as Profile["city"])}>
          {keysOf(CITY_CENTRES).map((city) => <option key={city}>{city}</option>)}
        </select>
      </div>
      <TextField
        label="Delivery address" autoComplete="street-address" maxLength={300} value={value.address}
        onChange={(e) => set({ address: e.target.value })} error={errors.address}
        hint={`If empty, orders go to ${CITY_CENTRES[value.city].address}.`}
      />
      <LocationPicker city={value.city} point={value.point} onChange={(point) => set({ point })} />
    </>
  );
}

const MAX_KM_FROM_CENTRE = 60;

function LocationPicker({ city, point, onChange }: { city: Profile["city"]; point: ProfileDraft["point"]; onChange: (point: ProfileDraft["point"]) => void }) {
  const [note, setNote] = useState<string | null>(null);

  function locate() {
    if (!navigator.geolocation) return setNote("This browser cannot share a location.");
    setNote("Finding your location");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const here = { lat: coords.latitude, lng: coords.longitude };
        if (haversineKm(here, CITY_CENTRES[city]) > MAX_KM_FROM_CENTRE) {
          return setNote(`You seem to be outside ${city}, so delivery times stay measured from the city centre.`);
        }
        onChange(here);
        setNote(null);
      },
      () => setNote("Your location was not shared. Delivery times stay measured from the city centre."),
      { timeout: 10_000 },
    );
  }

  return (
    <div>
      <p className="text-sm text-steel-600">
        Delivery times are measured from {point ? "your shared location" : `the centre of ${city}`}.
      </p>
      <button type="button" className="btn mt-2" onClick={point ? () => onChange(null) : locate}>
        {point ? "Stop using my location" : "Use my location"}
      </button>
      <p role="status" className="mt-1 text-sm text-steel-600">{note}</p>
    </div>
  );
}
