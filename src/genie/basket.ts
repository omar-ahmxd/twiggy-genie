import type { CartOut, DishOut, Sort, ToolInput, ToolOutput } from "../contracts";
import type { Allergen } from "../core/allergens";
import { baseName } from "../core/finder";
import type { Option } from "./messages";
import type { CallTool } from "./toolbox";
import { asQuery, NO_WISHES, type Wishes } from "./wishes";

const OPTIONS_SHOWN = 3;
export type SearchInput = ToolInput<"search_restaurants">;
type SearchOutput = ToolOutput<"search_restaurants">;
export type Found = {
  /** Up to three different dishes, best first, and everything that fits. */
  dishes: Option[]; all: Option[];
  /** False if a wish could not be met. Then the user chooses before anything is added. */
  exact: boolean;
  /** The filters that the search had to drop. */
  relaxed: string[];
  /** Something fits, but only at restaurants that the cart leaves no room for. */
  elsewhere: boolean;
  match: SearchOutput["restaurant_match"];
  /** Dishes that exist, but not for this user, and why. */
  unavailable: NonNullable<SearchOutput["unavailable"]>;
};
const IN_ORDER: Partial<Record<Sort, (a: Option, b: Option) => number>> = {
  price_low_to_high: (a, b) => a.price - b.price, price_high_to_low: (a, b) => b.price - a.price,
  rating: (a, b) => b.rating - a.rating, delivery_time: (a, b) => a.eta_minutes - b.eta_minutes,
};

/** The cart and the known dishes of one turn. Everything the user stated is applied here, whoever asks. */
export async function openBasket(call: CallTool, onCart: (cart: CartOut) => void) {
  const first = await call("view_cart", {});
  let cart = first.cart!;
  let wishes: Wishes = NO_WISHES;
  const names = new Map<string, string>(); // restaurant id -> name

  async function menu(restaurantId: string) {
    const result = await call("get_menu", { restaurant_id: restaurantId });
    if (!result.ok) return { result, dishes: [] };
    names.set(restaurantId, result.restaurant!.name);
    const dishes = result.dishes!.filter((d) => d.orderable).map((d): Option => ({ ...d, restaurant_name: result.restaurant!.name }));
    return { result, dishes };
  }

  async function change(input: ToolInput<"add_to_cart">, limit = wishes.total): Promise<ToolOutput<"add_to_cart">> {
    const args = { ...input };
    // Limits the user stated always reach the server, even if the model leaves them out.
    if (limit !== null && input.quantity !== 0 && (cart.max_total === null || limit <= cart.max_total)) args.max_total = Math.max(1, Math.floor(limit));
    const result = await call("add_to_cart", args);
    // Another tab may have changed the cart. Then the refusal carries the current one.
    if (result.cart) { cart = result.cart; onCart(cart); }
    return result;
  }
  const remove = (dishId: string) => change({ dish_id: dishId, quantity: 0, mode: "set" });
  /** What the user ruled out goes into the search as strict filters. */
  const withWishes = (input: SearchInput, w = wishes): SearchInput => {
    const query = [input.query, asQuery(w)].filter(Boolean).join(" ").slice(0, 200);
    return { ...input, limit: 20, ...(query && { query }), ...((wishes.diet === "veg" || wishes.diet === "jain") && { veg_only: true }) };
  };

  /** What stays in the cart beside this dish. One dish from another restaurant gives way, because a cart holds one restaurant. */
  const beside = (restaurantId: string, replaced?: string) => (restaurantId !== cart.restaurant_id ? 0
    : cart.items.reduce((sum, i) => sum + (i.dish_id === replaced ? 0 : i.line_total), 0));

  return {
    beside,
    /** Whether the user could really choose this dish: the limit and the one-restaurant rule allow it. */
    canTake: (d: Pick<Option, "price" | "restaurant_id">, quantity: number, replaced?: string) =>
      (cart.items.length <= 1 || d.restaurant_id === cart.restaurant_id)
      && (wishes.each === null || d.price <= wishes.each)
      && (wishes.total === null || beside(d.restaurant_id, replaced) + d.price * quantity <= wishes.total),
    get wishes() { return wishes; },
    set wishes(next: Wishes) { wishes = next; },
    get cart() { return cart; },
    menu, change, remove,
    async empty() { for (const i of cart.items) await remove(i.dish_id); },

    /** The dish as the server has it for this user, whatever was said in this chat. */
    async exists(dish: string): Promise<{ dish: Option | null; unavailable: Found["unavailable"] }> {
      const result = await call("search_restaurants", { query: dish.slice(0, 200), limit: 1 });
      const [found] = result.ok && result.relaxed!.length === 0 ? result.restaurants! : [];
      return { dish: found ? { ...found.matching_dishes[0], restaurant_name: found.name } : null, unavailable: result.unavailable ?? [] };
    },

    /** How many dishes at open restaurants list this allergen, whatever the wishes are. Null if the server gave no number. */
    async listing(allergen: Allergen): Promise<number | null> {
      return (await call("search_restaurants", { query: allergen.replace("_", " ") })).listed_allergens?.find((l) => l.allergen === allergen)?.dishes ?? null;
    },

    async search(input: SearchInput, suits: (dish: Option) => boolean, nearPrice?: number): Promise<Found> {
      let result = await call("search_restaurants", withWishes(input));
      // The server gives up on a food that no dish is named after. `suits` compares the names in any case.
      if (wishes.foods.length > 0 && result.relaxed?.includes("query")) result = await call("search_restaurants", withWishes(input, { ...wishes, foods: [] }));
      const { relaxed = [], restaurant_match: match = null, unavailable = [] } = result;
      const fitting = (result.restaurants ?? [])
        .flatMap((x) => { names.set(x.id, x.name); return x.matching_dishes.map((d): Option => ({ ...d, restaurant_name: x.name })); })
        .filter(suits);
      const order = nearPrice !== undefined ? (a: Option, b: Option) => Math.abs(a.price - nearPrice) - Math.abs(b.price - nearPrice) // in a swap the user has a price in mind
        : IN_ORDER[input.sort ?? "best_match"];
      if (order) fitting.sort(order);
      const all = fitting.filter((d) => cart.items.length <= 1 || d.restaurant_id === cart.restaurant_id);
      const seen = new Set<string>();
      const dishes = all.filter((d) => !seen.has(baseName(d.name)) && seen.add(baseName(d.name))).slice(0, OPTIONS_SHOWN);
      return { dishes, all, exact: result.ok && relaxed.length === 0 && dishes.length > 0, relaxed, elsewhere: all.length === 0 && fitting.length > 0, match, unavailable };
    },

    /** Replaces a dish. If the new one is refused, the old one comes back, so the cart is never left empty. */
    async swap(oldId: string, dish: Pick<Option, "id" | "restaurant_id">, quantity?: number): Promise<ToolOutput<"add_to_cart">> {
      const old = cart.items.find((i) => i.dish_id === oldId);
      if (!old) return { ok: false, message: "That dish is not in the cart." };
      if (cart.items.length > 1 && dish.restaurant_id !== cart.restaurant_id) {
        return { ok: false, message: `The other dishes in the cart are from ${cart.restaurant_name}, and a cart holds one restaurant.` };
      }
      const oldLimit = cart.max_total;
      await remove(oldId);
      const result = await change({ dish_id: dish.id, quantity: quantity ?? old.quantity });
      // Back to exactly what was there. The gate still judges it before any bill.
      if (!result.ok) await change({ dish_id: oldId, quantity: old.quantity, mode: "set" }, oldLimit);
      return result;
    },

    /** Only after the user agreed to a higher limit or none: the server allows that on an empty cart only. Returns the dishes that did not come back. */
    async rebuild(): Promise<string[]> {
      const lost: string[] = [];
      const items = cart.items;
      for (const i of items) await remove(i.dish_id);
      for (const i of items) if (!(await change({ dish_id: i.dish_id, quantity: i.quantity })).ok) lost.push(i.name);
      return lost;
    },

    /** The safe dishes that come with a refusal, as cards. */
    async alternatives(result: ToolOutput<"add_to_cart">, fits: (dish: DishOut) => boolean): Promise<Option[]> {
      const options: Option[] = [];
      for (const d of (result.alternatives ?? []).filter(fits)) {
        if (!names.has(d.restaurant_id)) await menu(d.restaurant_id);
        options.push({ ...d, restaurant_name: names.get(d.restaurant_id) ?? d.restaurant_id });
      }
      return options;
    },
  };
}
export type Basket = Awaited<ReturnType<typeof openBasket>>;
