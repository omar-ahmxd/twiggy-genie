import { it } from "vitest";
import { cityWith, find, isNamed, NAMES, report, type Raw } from "./helpers/sentences";

// A Veg Thali usually has paneer, so "no paneer" leaves it out too (core/ingredients.ts).
const OTHER: Record<string, (d: Raw) => boolean> = {
  chicken: (d) => !isNamed(d, "chicken"), mutton: (d) => !isNamed(d, "mutton") && !isNamed(d, "rogan"), paneer: (d) => !isNamed(d, "paneer") && !isNamed(d, "veg thali"), fish: (d) => !isNamed(d, "fish"),
  idli: (d) => !isNamed(d, "idli"), dosa: (d) => !isNamed(d, "dosa"), biryani: (d) => !isNamed(d, "biryani"),
};
// One test per wording, so that none of them takes long on a busy machine.
it.each(["no X, D", "no X, i want D", "no X, only D", "i don't like X, get me D", "no X, D please", "not X, D", "X nahi, D", "X nahi chahiye, D do", "without X, D", "X excluded, D", "X never, D", "no X but D", "D, no X", "D without X", "D, X nahi", "no thanks to X, D"])("another food is ruled out only where that is clear, and the dish beside it stays: %s", (form) => {
  const failures: string[] = [];
  let checked = 0;
  for (const [food, lacks] of Object.entries(OTHER)) for (const dish of NAMES) {
    const city = cityWith(dish, lacks);
    if (!city) continue;
    const query = form.replace("X", food).replace("D", dish.toLowerCase());
    const r = find(query, city);
    checked++;
    if (r.leftOut.filter((x) => x !== "rogan" || food !== "mutton").join() !== food) // Rogan Josh is mutton
      failures.push(`${query} -> left out: ${r.leftOut}`);
    const wrong = r.dishes.find((d) => !lacks(d) || !isNamed(d, dish));
    if (wrong || r.relaxed.length > 0 || r.dishes.length === 0) failures.push(`${query} -> ${wrong?.name}, relaxed ${r.relaxed}, unclear ${r.unclear}, unread ${r.unread}`);
  }
  report(checked, failures, 250);
});
