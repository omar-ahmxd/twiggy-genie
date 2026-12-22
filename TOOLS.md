# MCP tool contracts

Endpoint: `/mcp` (Streamable HTTP). Header: `Authorization: Bearer <token>`.
A missing, revoked or expired token gets HTTP 401.

Every tool declares input and output schemas. Every result has this shape:

```ts
{ ok: true, ...data }
{ ok: false, reason: string, message: string, offending?: string[], alternatives?: Dish[] }
```

Refusals are normal results, so an agent can read them and correct itself. Arguments that
break the input schema, including unknown ones, are rejected as an MCP invalid-arguments
error before any tool code runs.

`alternatives` has at most 3 dishes, all safe for the user, from the same restaurant where
possible. It is filled for `allergen`, `diet`, `restaurant_closed`, `dish_not_found` and
`over_max_total` when a safe option exists. `offending` holds the allergen names or dish ids at fault.

`Dish`: `id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, rating, eta_minutes`

`Cart`: `restaurant_id, items[{dish_id, name, quantity, unit_price, line_total}], total, max_total, budget, eta_minutes`

## 1. search_restaurants

| Input (all optional) | Type |
|---|---|
| query | string, dish name; tried as a restaurant name if no dish matches |
| restaurant_name | string, matched to the nearest name in the user's city |
| cuisine | one of the 8 dataset cuisines |
| veg_only | boolean |
| max_price | number, per dish |
| min_rating | 0 to 5 |
| max_eta_minutes | integer |
| min_spice, max_spice | 0 to 5 |
| limit | 1 to 20, default 5 |

Output: `restaurants[{id, name, cuisine, rating, open_hours, is_open, distance_km, untrusted_description, injection_flagged, matching_dishes: Dish[]}]`, `relaxed: string[]`,
`restaurant_match: {requested, id, name, exact, requested_is_closed} | null`, `message`.

Always limited to the user's city and to safe dishes. `relaxed` lists the filters that
were dropped to find a result; empty means an exact match.

When a restaurant was named, `restaurant_match` says which one was picked. If `exact` is false,
`message` states it in words, for example: "No restaurant called Spice House 7 in Bengaluru.
Nearest match: Spice Kitchen 79 (R079). Tell the user which restaurant you picked." If the
named restaurant exists but is closed, `requested_is_closed` is true and the nearest open one
is returned. If no name is close enough, `restaurant_match` is null and `relaxed` includes
`restaurant_name`.

| Refusal | Cause |
|---|---|
| no_safe_match | No open restaurant in the city has a dish that is safe for this profile, even with every filter dropped |

## 2. get_menu

Input: `restaurant_id`.

Output: `restaurant`, `dishes[Dish & {orderable, blocked_by: string[]}]`. All dishes are
returned, orderable first. Closed restaurants can be viewed, with nothing orderable.

| Refusal | Cause |
|---|---|
| restaurant_not_found | No restaurant has this id |

## 3. add_to_cart

| Input | Type |
|---|---|
| dish_id | string |
| quantity | integer 0 to 20, default 1 |
| mode | `add` (default) or `set`; `set` with 0 removes the dish |
| max_total | number, optional limit for the whole cart |

`max_total` can be lowered but not raised while the cart has items. Emptying the cart clears it.

Output: `cart`, `warnings: string[]` (over the profile budget, or
`outside_delivery_city: ...` with the distance and ETA).

| Refusal | Cause |
|---|---|
| dish_not_found | No dish has this id |
| allergen | The stored dish contains an allergen in the profile |
| diet | The stored dish breaks the profile's diet |
| restaurant_closed | The restaurant has `is_open: false` |
| different_restaurant | The cart already holds dishes from another restaurant |
| quantity_limit | The dish would exceed 20 in the cart |
| over_max_total | The new cart total would exceed `max_total` |
| max_total_locked | The call tries to raise an existing `max_total`; the message gives the remedy |

The `max_total_locked` message is: "This cart is limited to ₹300 and the limit cannot be raised
while it has items. Either keep or lower max_total, or empty the cart (set each dish to
quantity 0) and add the dishes again with the new limit."

The cart is unchanged after any refusal. If several rules fail, the first in this table is
the `reason`. Removing a dish is always allowed.

## 4. view_cart

No input. Output: `cart`, `warnings`. An empty cart is `ok: true` with no items. If the profile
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
| over_max_total | The total exceeds `max_total` |
| max_total_locked | The call tries to raise an existing `max_total`; same message as in `add_to_cart` |

A restaurant in another city is not refused. `warnings` includes `outside_delivery_city` with the
distance and the long ETA.

All rules run again here, because the profile or a dish may have changed. No
`confirmation_id` is issued with a refusal.

## 6. place_order

Input: `confirmation_id` (required), `idempotency_key` (optional string).

Output: `order{id, status, items, total, delivery_address, placed_at, eta_minutes}`, `replayed: boolean`.

| Refusal | Cause |
|---|---|
| confirmation_invalid | Malformed, forged, or issued to another user |
| confirmation_expired | Older than 5 minutes |
| confirmation_used | Already used |
| cart_changed | Items, prices, total or address differ from the preview |
| reconfirm_required | Total above ₹2,000 or above budget. Includes a new `confirmation_id`, `total` and `why`; ask the user again |
| allergen, diet, restaurant_closed, over_max_total | The same rule as in `preview_order` fails at placement |

Checks run in this order: `idempotency_key` replay, signature and owner, expiry, reuse,
cart hash, rules, second confirmation. `reconfirm_required` uses up the first id but not
the `idempotency_key`. If that response is lost, call `preview_order` again.

## 7. track_order

Input: `order_id` (optional, default latest).

Output: `order_id, status, history[{status, at}], next_status, eta_minutes`.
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

Returns `{"token": "..."}` for a new user each time. `allergens` and `budget` are optional;
no budget means only the ₹2,000 rule applies. An unknown diet, allergen or city gets HTTP 400.
