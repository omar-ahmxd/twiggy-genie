import Link from "next/link";
import { FoodMark } from "../icons";
import { ALLERGEN_LABELS, DIET_LABELS, rupees, type Profile } from "../labels";
import { CHOICE_ID } from "./new-chat";

const MARK = { veg: "veg", jain: "veg", eggetarian: "egg", nonveg: "nonveg" } as const;

/** What the server enforces on every order, always in view. New chat never leaves, so the row keeps its height. */
type Props = { user: Profile; disabled: boolean; /** Null if New chat starts without a question. */ asking: boolean | null; onNewChat: () => void };

export function HouseRules({ user, disabled, asking, onNewChat }: Props) {
  return (
    <div className="flex items-center gap-3 border-b border-steel-200 bg-white px-3 py-1 text-sm sm:px-6 short:py-0">
      <Link href="/profile" className="flex min-h-9 min-w-0 flex-1 flex-wrap items-center gap-x-3 rounded py-1">
        <span className="flex items-center gap-1.5 font-semibold"><FoodMark type={MARK[user.diet]} />{DIET_LABELS[user.diet]}</span>
        {user.allergens.length > 0 && (
          <span className="font-semibold text-mirch">No {user.allergens.map((a) => ALLERGEN_LABELS[a].toLowerCase()).join(", ")}</span>
        )}
        <span className="max-sm:hidden short:hidden">{user.city}</span>
        <span>{user.budget === null ? "No set budget" : `${rupees(user.budget)} budget`}</span>
        <span className="sr-only">Edit your rules</span>
      </Link>
      <button
        type="button" onClick={onNewChat} disabled={disabled} aria-expanded={asking ?? undefined} aria-controls={asking ? CHOICE_ID : undefined}
        className="min-h-9 shrink-0 rounded px-2 font-semibold text-leaf-800 not-disabled:hover:bg-leaf-100 disabled:cursor-not-allowed disabled:text-steel-600"
      >
        New chat
      </button>
    </div>
  );
}
