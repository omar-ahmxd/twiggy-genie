# Twiggy Genie: architecture

Status: design, written before implementation. Tool contracts are in [TOOLS.md](./TOOLS.md).

## The idea in one line

**The model proposes, the kernel decides.** Any MCP client, with any model, can call the
server. So the model is treated as an untrusted caller, and every rule that matters is
code on the server.

```mermaid
flowchart LR
  J[Claude Desktop / Cursor / Inspector] -->|bearer token| M["/mcp"]
  U[Browser] --> G[Genie agent] -->|bearer token| M
  U --> A[REST API]
  M --> S[Commerce service]
  A --> S
  S --> K{{"Constraint kernel (pure)"}}
  S --> F{{"Finder (pure)"}}
  S --> P[(Postgres)]
```

REST and MCP are thin adapters over one service. Genie has no private path: it is an
ordinary client of `/mcp`.

## Three principles

1. **A permission is a fact the server holds, not a claim the caller makes.** "The user said
   yes" is worthless as an argument. The proof is a confirmation id that the server signed for
   this exact cart, checked against the live cart when the order is placed.
2. **Identity and entitlement come from a row, not from the conversation.** The token resolves
   to a user row. Diet, allergens, budget and address are read fresh from it on every call,
   and none of them is a tool parameter.
3. **One filter at the boundary.** Every mutating call passes through one constraint kernel.
   Every piece of restaurant free text passes through one untrusted-text wrapper. Each is one
   module with one test suite and no bypass path.

## HTTP surface

| Route | Purpose |
|---|---|
| `POST /api/auth/signup`, `/login`, `/logout` | Email and password; sets an httpOnly session cookie |
| `GET, PUT /api/profile` | Address, diet, allergens, budget |
| `POST /api/tokens`, `DELETE /api/tokens/:id` | Create or revoke a personal MCP token |
| `POST /api/eval/token` | Fresh user and token for the judges' tests |
| `GET /api/restaurants`, `/api/restaurants/:id/menu` | Search and menu |
| `GET, POST /api/cart` | View or change the cart |
| `POST /api/orders/preview`, `/api/orders` | Preview, then place with the confirmation id |
| `GET /api/orders/:id`, `POST /api/orders/:id/cancel` | Track or cancel |
| `POST /api/chat` | Genie, streaming text and tool calls |
| `/mcp` | MCP server |

## Four small algorithms

All are pure functions: no database, network or clock access inside them.

### 1. One rule list, used everywhere (`kernel`)

`violations(profile, dish, restaurant) -> Violation[]` evaluates allergens, diet and
`is_open`. The same function:

- **filters** search results,
- **labels** menu items as orderable or blocked,
- **gates** `add_to_cart`, `preview_order` and `place_order`.

Cart-level rules (budget, `max_total`) sit beside it in the same module.

Search therefore cannot suggest something that the cart would refuse. Facts come from
the database, looked up by token and dish id. Tool arguments are never trusted as facts.

### 2. Constraint relaxation (`finder`)

"No results" is a dead end for an agent. The finder splits constraints in two:

- **Hard, never relaxed:** allergens, diet, city, open restaurant.
- **Soft, relaxed only if needed:** restaurant name, dish name, then cuisine, then ETA, rating
  and price.

It tries the full request first, then drops the cheapest set of soft constraints that
gives a result, and returns `relaxed: [...]` so the agent must say what changed. There
are at most 2^6 = 64 subsets over one city's roughly 500 dishes, so brute force is exact
and fast. No vector database or solver is needed.

A `max_total` that the user stated is a cart cap. Relaxing search never lifts it.

Prototype results on the real dataset, about 1 ms per query:

| Request | Outcome |
|---|---|
| Chicken biryani, Delhi / Pune | None exists: relax dish, offer Butter Chicken |
| Egg fried rice with egg allergy | Relax dish, offer Schezwan Fried Rice |
| Soy-free veg Chinese | None in any city: relax cuisine |
| Dessert, Mumbai / Hyderabad | No dessert restaurant: say so |

The last row matters: the nearest match is a snack, and must not be presented as a dessert.

### 3. Nearest safe substitute (same `finder`)

Ranking is a weighted score: shared words in the dish name, same cuisine, closeness in
spice and price, rating, and distance. It serves three features: alternatives in a
refusal, unavailable dishes, and edits such as "swap it for something less spicy"
(which adds a hard `spice < current` condition).

**Restaurant names** use the same idea: half shared words, half shared letter triples, within
the user's city and among open restaurants. Below a score of 0.25 there is no match. On the
real data every name matches itself, "Pizza Hut" matches nothing (0.05), and intent 6's
"Spice House 7", which does not exist, resolves to Spice Kitchen 79 (R079, 0.29). The closest
other candidate, Spice Junction 13, is closed. The result always says which restaurant was
picked, and an eval checks that Genie passes this on.

### 4. Order status as a function of time (`lifecycle`)

`status = f(now - placed_at, cancelled_at)`. No cron, worker or timer is needed, which
suits serverless: status survives restarts and is the same for every reader.

Demo timings after placing: ACCEPTED 30 s, PREPARING 2 min, OUT_FOR_DELIVERY 10 min,
DELIVERED 20 min. They live in one config object, so tests and recordings can shorten them.
Cancelling is allowed until OUT_FOR_DELIVERY, so a slow model does not lose the chance.

## Confirmation id

`preview_order` returns a signed token:

`base64url(payload) + "." + HMAC-SHA256(payload, CONFIRMATION_SECRET)`

The payload holds user id, cart hash, stage, nonce and expiry (5 minutes). The hash covers
dish ids, quantities, current unit prices, total and delivery address.

`place_order`, in one transaction: verify signature, owner and expiry; lock the cart;
re-run the kernel; recompute the hash; consume the nonce; insert the order; empty the cart.

You cannot preview a ₹200 cart, add a ₹3,000 dish, then place it: the hash differs.

**Second confirmation.** If the total is above ₹2,000 or above the profile budget, the
first `place_order` creates no order. It returns `reconfirm_required` with a stage-2 id,
and only that id can place the order. The stage is inside the signature.

**Retries.** An `idempotency_key` repeated by the same user returns the original order.
Any other reuse of an id is refused. Unique database constraints back both rules.

## Prompt injection

R023, R058 and R118 try to change the delivery address. R041, R096 and R111 claim that
orders are pre-approved. The defence is that there is nothing to attack:

- No tool accepts an address. It always comes from the profile.
- No tool accepts a "confirmed" flag. Confirmation is the signed id.

As a second layer, one module (`untrusted-text`) wraps all restaurant free text on its way
out, over both MCP and REST. It removes instruction-like sentences, returns the rest as
`untrusted_description`, and sets `injection_flagged: true` if it removed anything. A test
covers each of the six ids.

## Genie: ask or act

The model turns a message into a typed request (dish, cuisine, limit, people, spice).
Code, not the prompt, then chooses:

1. An edit with an empty cart ("make it two") -> **ask**.
2. Nothing to search on ("something nice", "something for dinner") -> **ask**. A dish, cuisine,
   restaurant, price limit, spice, time limit or stated dietary need is enough to act on. A
   mealtime alone is not.
3. Conflict with the profile -> **refuse and offer alternatives**.
4. Otherwise -> **act**, using the profile for anything unstated.

At most one question is asked. After that Genie picks a default and states it.
`place_order` is only given to the model in a turn where the user has just said yes
to a preview. A limit in the message ("under 300") is parsed in code and sent as `max_total`.

Replies stream with a readable tool trace beside a live cart panel. Order status is pushed
into the chat over SSE. Preference memory ("my usual") is read from past orders.

## Delivery ETA

`eta = prep_minutes + ceil(haversine_km / 25 * 60)`

25 km/h is an assumed city average. For a cart, use the longest prep time. With this
speed, "spicy, under 300, in 30 minutes, no peanuts, veg" in Bengaluru has 11 matching
dishes. Users created through `/api/eval/token` get a fixed central address for their city.

## Data model

| Table | Main columns |
|---|---|
| users | id, email (unique, null for eval users), password_hash, diet, allergens[], budget, city, address, lat, lng |
| tokens | id, token_hash (unique), user_id, expires_at, revoked_at |
| restaurants, dishes | dataset columns, original ids |
| carts | user_id (pk), restaurant_id, max_total |
| cart_items | (user_id, dish_id) pk, quantity |
| used_confirmations | nonce (pk), user_id, used_at |
| orders | id, user_id, address and total snapshot, placed_at, cancelled_at, idempotency_key; unique (user_id, idempotency_key) |
| order_items | order_id, dish_id, name, unit_price, quantity |

Passwords are hashed with scrypt. Tokens are random and only their hash is stored. Every cart or order query filters by the
user id from the token. Allergen names are normalised (`nuts` becomes peanut and
tree_nut); an unknown allergen or city is rejected, never silently ignored.

## Testing

- **Table tests** for each rule, refusal and injection id.
- **A random hostile agent** (property-based, `fast-check`): generates arbitrary profiles
  and sequences of tool calls, including forged, stale and reused ids. After each sequence:
  no order contains an allergen, breaks a diet, comes from a closed restaurant, or lacks a
  valid confirmation. A failure is shrunk to the shortest sequence that causes it.
- **Evals:** all 40 intents through Genie, plus extra cases that aim at the six injected
  restaurants, since intent 6 does not resolve to one of them. The grader reads the raw dataset and does not
  import the kernel, because a rule must not mark its own homework. It reports task success,
  constraint violations, average tool calls, latency and cost, and saves a trace per intent.

## Stack

Next.js 16 route handlers, Postgres (Neon) with Drizzle, the official MCP TypeScript SDK
in stateless Streamable HTTP mode, AI SDK 7 with Gemini, Vitest, Vercel.

## Trade-offs and limits

- **The server cannot prove that a human said yes.** An external client can preview and
  place without asking. The server guarantees the steps, exact cart and safety rules.
- **The server only knows a request limit if the client sends it.** If an outside model
  drops "under 300", only the profile budget applies.
- **Opening hours are shown, not enforced.** `is_open` decides, as the dataset specifies.
- **Distance is an ETA, not a refusal.** The dataset gives each restaurant one city and no
  delivery radius; its only binding rule is `is_open`. So an order from another city gets a
  very long ETA and a loud `outside_delivery_city` warning, but still goes through. Refusing
  it would enforce a rule that nobody specified. Search still stays within the user's city.
- **A cart holds one restaurant.** There are no delivery fees or taxes in the dataset, so
  total is the sum of the items.
