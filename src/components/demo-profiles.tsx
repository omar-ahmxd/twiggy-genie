"use client";

import { useState } from "react";
import { api } from "./api";
import { FoodMark } from "./icons";
import type { Profile } from "./labels";
import { useEnterHome } from "./use-enter-home";

type Demo = { title: string; detail: string; mark: "veg" | "egg" | "nonveg"; profile: Pick<Profile, "diet" | "allergens" | "city" | "budget"> };

const DEMOS: Demo[] = [
  { title: "Vegetarian, peanut allergy", detail: "Bengaluru, ₹500 budget", mark: "veg", profile: { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 } },
  { title: "Jain", detail: "Mumbai, ₹400 budget", mark: "veg", profile: { diet: "jain", allergens: [], city: "Mumbai", budget: 400 } },
  { title: "Eggetarian, no dairy", detail: "Delhi, ₹800 budget", mark: "egg", profile: { diet: "eggetarian", allergens: ["dairy"], city: "Delhi", budget: 800 } },
  { title: "Eats meat, shellfish allergy", detail: "Hyderabad, no set budget", mark: "nonveg", profile: { diet: "nonveg", allergens: ["shellfish"], city: "Hyderabad", budget: null } },
];

export function DemoProfiles() {
  const [starting, setStarting] = useState<string | null>(null);
  const enterHome = useEnterHome();
  const [error, setError] = useState<string | null>(null);

  async function start(demo: Demo) {
    setStarting(demo.title);
    setError(null);
    const result = await api("/api/auth/demo", "POST", demo.profile);
    setStarting(null);
    if (result.error) setError(result.error); else enterHome();
  }

  return (
    <div>
      <ul className="grid gap-2">
        {DEMOS.map((demo) => (
          <li key={demo.title}>
            <button
              type="button"
              onClick={() => start(demo)}
              disabled={starting !== null}
              className="flex w-full items-center gap-3 rounded-lg border border-steel-200 bg-white px-4 py-3 text-left text-ink transition-colors hover:border-haldi hover:bg-haldi-100 disabled:cursor-wait"
            >
              <FoodMark type={demo.mark} />
              <span className="flex-1">
                <span className="block leading-tight font-bold">{demo.title}</span>
                <span className="text-sm text-steel-600">{demo.detail}</span>
              </span>
              <span className="font-semibold text-leaf-800">{starting === demo.title ? "Starting" : "Start"}</span>
            </button>
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="mt-3 rounded-lg bg-mirch-100 p-3 text-mirch">{error}</p>}
    </div>
  );
}
