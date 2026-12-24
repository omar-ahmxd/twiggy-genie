import type { GenieData, Option } from "@/genie/messages";
import { FoodMark, Spice } from "../icons";
import { ALLERGEN_LABELS, rupees, withCommas } from "../labels";

type Active = { active: boolean; onSend: (text: string) => void };

export function Question({ question, active, onSend }: Active & { question: GenieData["question"] }) {
  return (
    <div>
      <p className="text-lg">{withCommas(question.text)}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {question.chips.map((chip) => (
          <button key={chip} type="button" className="btn rounded-full" disabled={!active} onClick={() => onSend(chip)}>{withCommas(chip)}</button>
        ))}
      </div>
      {question.credit && <a href={question.credit.href} target="_blank" rel="noreferrer" className="mt-2 inline-block text-sm text-steel-600 underline">{question.credit.text}</a>}
    </div>
  );
}

export function DishOptions({ dishes, active, onSend }: Active & { dishes: Option[] }) {
  return (
    <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3" aria-label="Dishes to choose from">
      {dishes.map((dish) => (
        <li key={dish.id}>
          <button
            type="button"
            disabled={!active}
            onClick={() => onSend(`I’ll have the ${dish.name} from ${dish.restaurant_name}`)}
            className="group flex h-full w-full flex-col rounded-xl border border-steel-200 bg-white p-3 text-left transition-colors enabled:hover:border-leaf-800 disabled:cursor-default"
          >
            <span className="flex w-full items-start gap-2">
              <span className="mt-1"><FoodMark type={dish.veg_type} /></span>
              <span className="min-w-0 flex-1 leading-tight font-bold wrap-anywhere">{dish.name}</span>
              <span className="font-bold tabular-nums">{rupees(dish.price)}</span>
            </span>
            <span className="mt-1 text-sm text-steel-600 wrap-anywhere">{dish.restaurant_name}</span>
            <span className="mt-1 flex flex-wrap items-center gap-x-3 text-sm text-steel-600">
              <span>Rated {dish.rating}</span><span>{dish.eta_minutes} min</span><Spice level={dish.spice_level} />
            </span>
            <span className="mt-1 mb-3 text-sm text-steel-600">
              {dish.allergens.length > 0 ? `Contains ${dish.allergens.map((a) => ALLERGEN_LABELS[a].toLowerCase()).join(", ")}` : "No listed allergens"}
            </span>
            {active && <span className="mt-auto w-full rounded-lg bg-leaf-100 py-1.5 text-center font-semibold text-leaf-800 group-hover:bg-leaf-800 group-hover:text-white">Choose this</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}
