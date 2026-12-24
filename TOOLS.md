# MCP tool contracts

Endpoint: `/mcp` (Streamable HTTP). Header: `Authorization: Bearer <token>`.
A missing, revoked or expired token gets HTTP 401. Every answer is JSON, so `Accept: application/json` alone is enough,
and so is `*/*` or no `Accept` at all. Only `POST` is served; with a valid token,
`GET` and `DELETE` get HTTP 405.

Every tool declares input and output schemas. They avoid type lists and `exclusiveMinimum`, which some clients refuse. Every result has this shape:

```ts
{ ok: true, ...data, message?: string }
{ ok: false, reason: string, message: string, offending?: string[], alternatives?: Dish[], ...data }
```

A refusal has other data only where a tool below says so.

Refusals are normal results, so an agent can read them and correct itself. Arguments that
break the input schema, including unknown ones, are rejected before any tool code runs, with a tool error
(`isError: true`) that says "MCP error -32602: Input validation error" and names the field. Text with a NUL character
and rupee limits above ₹10,00,000 are rejected in the same way. An unexpected server error is a tool error with a generic message.

`alternatives` has at most 3 dishes, all safe for the user. It is filled for `allergen`, `diet`,
`restaurant_closed` and `over_max_total` when a safe option exists. If the cart has dishes, they come
only from its restaurant and fit in `max_total`: beside the cart after `add_to_cart`, or in place of
the refused dish after `preview_order` and `place_order`. If the cart is empty, they come from the
same restaurant where possible, else from the user's city. If no dish fits, the list is empty. `offending` holds what is
at fault: the allergen names for `allergen`, the restaurant's id for `restaurant_closed` and `different_restaurant`, else dish ids.

In every optional input, `null` means the same as leaving it out, because some clients send `null` for
everything they do not use.

`Dish`: `id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, rating, eta_minutes`

`Cart`: `restaurant_id, restaurant_name, items[{dish_id, name, quantity, unit_price, line_total}], total, max_total, budget, eta_minutes`

In a `Cart`, `max_total` and `budget` are null if there is none, and the restaurant and `eta_minutes` are null if it is empty.
Ids in the inputs have at most 100 characters.

## 1. search_restaurants

| Input (all optional) | Type |
|---|---|
| query | string of at most 200 characters, dish name or a sentence; see below |
| restaurant_name | string of at most 200 characters, a name or an id such as R041. A name is matched by its number, else by its words, else to the nearest name in the user's city |
| cuisine | `South Indian`, `Chinese`, `Street Food`, `Healthy`, `North Indian`, `Seafood`, `Biryani` or `Desserts` |
| veg_only | boolean. Strict like an exclusion, never relaxed |
| sort | `best_match` (default), `price_low_to_high`, `price_high_to_low`, `rating` or `delivery_time` |
| min_price, max_price | rupees per dish, up to 10,00,000; `max_price` at least 1 |
| min_rating | 0 to 5, fractions allowed. The rating of the dish |
| max_eta_minutes | integer, at least 1 |
| min_spice, max_spice | integer 0 to 5 |
| limit | 1 to 20, default 5 |

Output: `restaurants[{id, name, city, cuisine, rating, open_hours, is_open, distance_km, untrusted_description, injection_flagged, matching_dishes: Dish[], matching_total?}]`, `relaxed: string[]`,
`restaurant_match: {requested, id, name, exact, requested_is_closed} | null`, `unavailable?`, `unchecked?`, `listed_allergens?`, `message?`.

With `sort`, the first dish of the first restaurant is the first of all that fit, so with `price_low_to_high` it is the
cheapest. Each restaurant lists its dishes in this order, and restaurants follow the order of their first dish.
`rating` is the rating of the dish.

`query` is also read for:

- exclusions, which are strict and never relaxed; see below;
- diet: "vegetarian", "veg", "jain" (strict), and "nonveg" for dishes with meat;
- spice: "spicy" is at least 3; "mild", "less spicy", "not too spicy" are at most 2, unless `min_spice` or `max_spice` is given;
- "under 300", "above 200 rupees", "200 to 300 rupees" and "in 30 minutes", unless the same limit is given as an input. The
  number itself is included: "under 300" finds a dish for ₹300;
- "cheapest", "most expensive", "fastest" and "top rated", unless `sort` is given;
- a cuisine, or a restaurant name such as "dosa from Sweet Corner 85".

Common misspellings are matched to the menu, and `message` says how they were read. If part of the
query cannot be used or checked, `relaxed` includes `query`, and `message` names that part. So "chicken 65" is not an
exact match for another chicken dish.

**Asking for an allergen**

`query` also finds dishes by their listed allergens, so "peanuts", "moongfali" and "which dishes have nuts" find every dish that
lists peanut (or tree nut), and not only names with that word. With `best_match`, names that have the word come first. If the
words together name a dish ("egg biryani"), only the name counts.

`listed_allergens: [{allergen, dishes, for_user}]` is then given, also with `no_safe_match`. `dishes` counts the dishes at open
restaurants in the user's city that list the allergen, whatever else the query says. `for_user` counts those that are safe for the
profile. `message` says the same: "39 dishes at open restaurants in Mumbai list peanut, and none of them is safe for this user."
The profile always wins: such a user gets no peanut dish, and `unavailable` gives the reason. To answer "what has peanuts?",
use these numbers, not the length of the list, which holds only the best few.

The data lists only the seven allergens. "Cashews" therefore finds dishes that list tree nut, with `query` in `relaxed`,
because the data does not say which nut it is. "Prawn" and "crab" are names on the menu and are matched by name.

**Exclusions**

| In the query | What happens |
|---|---|
| "no peanuts", "without nuts", "dairy free", "allergic to soy", "I can't eat eggs", "peanuts nahi chahiye" | Dishes with that allergen are left out. A food that is no allergen, such as chicken, is left out by dish name |
| "no chicken, eggs and nuts" | The "no" covers the whole list |
| "no penuts" | Read as peanut; `message` says "Spelling read as: penut -> peanut." |
| "not from Dosa House 41", "anything but Chinese" | That restaurant or cuisine is left out. A restaurant that the city does not have is named in `message` as not checked |
| "no allergies", "no preference" | Nothing is left out |
| "eggs no, rice", "peanuts bilkul nahi, rice" | The "no" can also stand after the food |
| "no fish, i want chicken" | The "no" ends at a wish. "no fish, chicken" is read in the same way, and `message` says "Taken as wanted, not as ruled out: chicken." An allergen in that place is left out |
| "eggs no rice" | Unclear. An allergen beside a "no" is left out to be safe, any other food is neither left out nor searched for, and `message` asks |
| "no chickpeas", "no red meat", "no garlic" | The menu lists only seven allergens. For other foods the server uses a table of the usual ingredients of each of the 46 dishes (`src/core/ingredients.ts`), which errs towards "it has it": "no chickpeas" leaves out Chole Bhature, Pani Puri, Vada Pav and the rest, and `message` says "Left out: chickpea." |
| "paneer biryani no celery" | A food that the table does not know either. `unchecked` is `["celery"]`, `relaxed` includes `query`, and everything else in the query is applied |
| "no egg fried rice" | Unclear: is the rice wanted? Egg is left out, "fried, rice" is not searched for, `relaxed` includes `query`, and `message` asks. "fried rice, no egg" is clear |

`message` always names what was really left out: "Left out: peanut, chicken." A food in or beside an unclear "no" is never
searched for as a wish. Without a negative word in the query, nothing is left out.

Always limited to the user's city, to open restaurants and to safe dishes. `relaxed` lists the filters that were dropped to
find a result; empty means an exact match. It can name `restaurant_name`, `query`, `cuisine`, `spice` (`min_spice` and
`max_spice`), `max_eta_minutes`, `min_rating`, `min_price` and `max_price`.

`matching_dishes` holds at most 5 dishes per restaurant. If more match, `matching_total` gives their
number and `message` says that `get_menu` shows all. `message` also says when more restaurants match
than `limit` allows.

When a restaurant was named, `restaurant_match` says which one was picked, and `message` always
describes the restaurants that are really in the list:

| Named | Result |
|---|---|
| A number that exists in the city | That restaurant, even if the words are wrong: "No restaurant called Spice House 7 in Bengaluru. Nearest match: Dosa Junction 7 (R007). Tell the user which restaurant you picked." |
| "Spice Junction", and only one has that name | That restaurant, `exact: true` |
| "Dosa Junction", and several have that name | All open ones; `message` lists them |
| A closed restaurant, with or without its number | `requested_is_closed: true`, "Spice Junction 13 is closed.", and open ones instead |
| A restaurant without a dish that fits | `relaxed` includes `restaurant_name`, and `message` says that the results are from other restaurants. `id` and `name` stay only if the name was exact |
| No similar name | `id` and `name` are null, `relaxed` includes `restaurant_name` |

`unavailable` tells why a dish that was asked for, and exists in the city, is not offered as asked. It has one entry
per reason for at most two dishes, also with `no_safe_match`, and `message` says the same in words. If the request itself is
the reason ("no peanuts", `veg_only`), and not the profile, the entry has `by_request: true`, and `message` says "contains
peanut, which this request rules out" or "is not veg, as this request asks":

| reason | because | Extra field | `message` |
|---|---|---|---|
| allergen | "dairy" | | "Paneer Butter Masala is available but contains dairy." |
| diet | "veg" | | "... does not fit the veg diet." |
| restaurant_closed | the restaurant | | "... its restaurant Spice Junction 13 is closed." |
| too_dear | "₹300" | `lowest_price` | "Crab Masala is available from ₹395, above the limit of ₹300." |
| too_slow | "15 minutes" | `earliest_minutes` | "Crab Masala is available in 30 minutes at the earliest, later than the limit of 15 minutes." |

The first three are given only if no restaurant can offer the dish for this request, and such a dish is never in the list. If an
open restaurant has the dish, the reason is what rules it out there; `restaurant_closed` means that only closed restaurants have
it. A dish that the request rules out in another way ("chicken biryani, no chicken") is explained in `message` only. If a cuisine,
spice, rating or restaurant filter kept the dish out, `relaxed` names that filter instead.
For the last two, only dishes that this user can order count, and only the named restaurant if it has the dish.

| Refusal | Cause |
|---|---|
| no_safe_match | No open restaurant in the city has a dish that is safe for this profile and fits the exclusions in `query`, even with every other filter dropped |

## 2. get_menu

Input: `restaurant_id`, in upper or lower case.

Output: `restaurant`, `dishes[Dish & {orderable, blocked_by: string[]}]`. All dishes are
returned, orderable first. Closed restaurants can be viewed, with nothing orderable. `restaurant` has the fields of a
restaurant in search, without the dishes. `blocked_by` holds `allergen`, `diet` and `restaurant_closed`, whichever apply.

| Refusal | Cause |
|---|---|
| restaurant_not_found | No restaurant has this id |

## 3. add_to_cart

| Input | Type |
|---|---|
| dish_id | string, in upper or lower case |
| quantity | integer 0 to 20, default 1. A dish can be in the cart at most 20 times |
| mode | `add` (default) or `set`. Quantity 0 removes the dish in both modes |
| max_total | integer up to 10,00,000, optional limit for the whole cart. Only for a limit that the user stated |

`max_total` can be lowered but not raised while the cart has items. Emptying the cart clears it. `0`
means "not given", because some models send it for "no limit" and no dish costs ₹0. It does not lift
an earlier limit.

The profile budget is not a limit. Above it, the user confirms a second time and the order goes through.
If `max_total` equals the budget and stops the cart, `message` says so.

Output: `cart`, `warnings: string[]`. A warning starts with `reconfirmation:` (above the profile budget or above ₹2,000),
`outside_delivery_city:` (with the distance and ETA), or `allergen:`, `diet:` or `restaurant_closed:` for a dish in the cart
that is no longer safe. If `add` raised the quantity of a dish that was
already in the cart, `message` says so: "Masala Dosa was 10, now 20", and how to correct it. A new dish beside others
gives "Added beside what was there. The cart has: ...", and how to finish a swap. After a removal it says
what is left: "Removed Masala Dosa. The cart has: 1 x Rava Upma (D0004)."

| Refusal | Cause |
|---|---|
| dish_not_found | No dish has this id. No alternatives, because the intended dish is unknown |
| not_in_cart | Quantity 0 for a dish that exists but is not in the cart. "Nothing changed. The cart has: ..." The result includes `cart` |
| allergen | The stored dish contains an allergen in the profile |
| diet | The stored dish breaks the profile's diet |
| restaurant_closed | The restaurant has `is_open: false` |
| different_restaurant | The cart already holds dishes from another restaurant. Ask the user which to keep, or place two orders |
| quantity_limit | The dish would exceed 20 in the cart |
| max_total_locked | The call tries to raise an existing `max_total`; the message gives the remedy |
| over_max_total | The new cart total would exceed `max_total` |

While the cart has items the limit can only stay or get lower. If the user raised or removed it, the `max_total_locked`
message says that this is allowed, and lists the exact `add_to_cart` calls that empty the cart and add the dishes again. With
`max_total` 1000000, the highest value, these calls carry no limit. They are only for a change that the user asked for.

The cart is unchanged after any refusal. If several rules fail, the first in this table is
the `reason`. Removing a dish is always allowed.

## 4. view_cart

No input. Output: `cart`, `warnings` as in `add_to_cart`. An empty cart is `ok: true` with no items. If the profile
changed and an item is no longer safe, `warnings` names it. This tool has no refusals.

## 5. preview_order

Input: `max_total` (optional, same rule as above).

Output: `cart`, `delivery_address`, `confirmation_id`, `expires_at`, `warnings`,
`will_require_reconfirmation: boolean`.

| Refusal | Cause |
|---|---|
| empty_cart | Nothing to order |
| allergen | An item contains an allergen in the current profile |
| diet | An item breaks the current diet |
| restaurant_closed | The restaurant is now closed |
| max_total_locked | The call tries to raise an existing `max_total`; same message as in `add_to_cart` |
| over_max_total | The total exceeds `max_total` |

A restaurant in another city is not refused. `warnings` includes `outside_delivery_city` with the
distance and the long ETA.

`confirmation_id` has 11 characters, for example `7KQ4-MXWA-3RT` without the hyphens. Upper or lower case,
spaces and hyphens make no difference when it is sent back. It works for 5 minutes, until `expires_at`. A new preview does
not cancel an older one, but only the newest 50 ids of a user are kept.

All rules run again here, because the profile or a dish may have changed. No
`confirmation_id` is issued with a refusal.

## 6. place_order

Input: `confirmation_id` (required), `idempotency_key` (optional string of 1 to 200 characters).

To retry a call, repeat the same `confirmation_id` and `idempotency_key`: the original order comes
back with `replayed: true` and its present status. Without a key, the retry gets `confirmation_used`. Use a new key for every
new order.

Output: `order{id, status, restaurant_id, items, total, delivery_address, placed_at, eta_minutes}`, `replayed: boolean`.

| Refusal | Cause |
|---|---|
| confirmation_invalid | Not recognised: misspelled, forged, issued to another user, or no longer stored (from a day after it expired, or after 50 newer ones). The answer is the same for all |
| idempotency_key_reused | The key already belongs to an order made with another confirmation. Nothing was ordered; call again with a new key |
| confirmation_expired | 5 minutes old or more |
| confirmation_used | Already used, or another order was placed after it |
| cart_changed | Items, prices, total, address or delivery point differ from the preview |
| allergen, diet, restaurant_closed, over_max_total | The same rule as in `preview_order` fails at placement |
| reconfirm_required | Total above ₹2,000 or above budget. Includes a new `confirmation_id`, `expires_at`, `total` and `why`; ask the user again |

The replay is looked up first: if the user already has an order with this `idempotency_key` and this `confirmation_id`, it comes
back at once, even if the id has expired and whatever the cart holds now. Otherwise the checks run in the order of the table, and
the first that fails is the `reason`.

`reconfirm_required` uses up the first id but not the `idempotency_key`, so the second confirmation works with the same key. If
that response is lost, or the first id is sent again by mistake, the same call returns `reconfirm_required` with the same second
id, as long as the cart is unchanged and neither id has expired. This never counts as the second yes.

An order cancels all other open ids of the user. Any other refusal leaves the id usable.

## 7. track_order

Input: `order_id` (optional, default latest).

Output: `order_id, status, history[{status, at}], next_status: {status, at} | null, eta_minutes`. `eta_minutes` is the estimate
from when the order was placed. `next_status` is null after `DELIVERED` and `CANCELLED`.
Status: `PLACED`, `ACCEPTED`, `PREPARING`, `OUT_FOR_DELIVERY`, `DELIVERED` or `CANCELLED`.

| Refusal | Cause |
|---|---|
| order_not_found | No such order, or it belongs to another user |

## 8. cancel_order

Input: `order_id` (required). Output: `order_id, status: "CANCELLED"`. Cancelling twice is harmless.
Allowed in `PLACED`, `ACCEPTED` and `PREPARING`: 10 minutes at the default timings.

| Refusal | Cause |
|---|---|
| order_not_found | No such order, or it belongs to another user |
| too_late_to_cancel | The order is already `OUT_FOR_DELIVERY` or `DELIVERED` |

## Getting a test token

`POST /api/eval/token`

```json
{"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500}
```

Returns `{"token": "..."}` for a new user each time. The token works for 90 days. `allergens`, `budget`, `address`, and `lat` with
`lng` are optional; no budget means only the ₹2,000 rule applies. `allergies` is accepted for `allergens`, `vegetarian` and
`non-vegetarian` for the diets, and a budget may be text such as `"500"`. An unknown diet, allergen, city
or field name gets HTTP 400, so a misspelled `alergens` is never read as "no allergies".
