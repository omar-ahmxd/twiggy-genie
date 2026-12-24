# Twiggy Genie: architecture

Status: the design came first. This file now describes what is built. Tool contracts are in [TOOLS.md](./TOOLS.md).

[HTTP surface](#http-surface) · [Algorithms](#four-small-algorithms) · [Confirmation id](#confirmation-id) ·
[Prompt injection](#prompt-injection) · [Rate limits](#rate-limits) · [Genie](#genie-ask-or-act) · [Data model](#data-model) ·
[Testing](#testing) · [Deployment](#deployment-vercel-and-neon) · [Limits](#trade-offs-and-limits)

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

REST and MCP are thin adapters over one service. Genie has no private path to the cart or to an order: for
those it is an ordinary client of `/mcp`. Only the user's profile and list of past orders are read directly.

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
| `GET, POST /api/tokens`, `DELETE /api/tokens/:id` | List, create or revoke personal MCP tokens |
| `POST /api/auth/demo` | A throwaway user with the chosen profile, signed in at once |
| `POST /api/eval/token` | Fresh user and token for the judges' tests |
| `GET /api/restaurants`, `/api/restaurants/:id/menu` | Search and menu |
| `GET, POST /api/cart` | View or change the cart |
| `POST /api/orders/preview`, `/api/orders` | Preview, then place with the confirmation id |
| `GET /api/orders/:id`, `POST /api/orders/:id/cancel` | Track or cancel |
| `GET /api/orders/:id/events` | Pushes each status change of an order (SSE). Looks every 2 seconds while the order can be cancelled, because another app may cancel it, else at least every 15 |
| `POST /api/traps/:id` | Runs one trap of the gallery at `/traps`. Public |
| `GET /api/evals/:id` | The chat and the checks of one case in the published eval run. Public |
| `POST /api/chat` | Genie, streaming text and tool calls |
| `/mcp` | MCP server |

`src/proxy.ts` sends a visitor without a session cookie from `/profile` to `/login`, before the page starts.
It only looks for the cookie; the page still checks the session.

**Order status in the chat.** A page holds one event stream at most, because a browser opens only six connections to a site
over HTTP/1.1, for all its tabs together. Other orders that are in view are asked about every 3 seconds, and orders out of
view not at all (`src/components/chat/use-tracking.ts`). A stream closes itself after 240 seconds, before the platform does it,
and the browser connects again.

Every page and route sends `X-Content-Type-Options: nosniff`, a `Referrer-Policy`, and headers that stop
other sites from framing it. `X-Powered-By` is off.

## Four small algorithms

All are pure functions: no database, network or clock access inside them.

### 1. One rule list, used everywhere (`kernel`)

`violations(profile, dish, restaurant) -> Violation[]` evaluates allergens, diet and
`is_open`. The same function:

- **filters** search results,
- **labels** menu items as orderable or blocked,
- **gates** `add_to_cart`, `preview_order` and `place_order`.

The second confirmation (`reconfirmReasons`: budget and ₹2,000) sits beside it in the same module. The limit for the whole
cart, `max_total`, is a rule of the commerce service (`overMaxTotal` in `src/commerce/service.ts`), because it belongs to the
stored cart.

Search therefore cannot suggest something that the cart would refuse. Facts come from
the database, looked up by token and dish id. Tool arguments are never trusted as facts.

### 2. Constraint relaxation (`finder`)

"No results" is a dead end for an agent. The finder splits constraints in two:

- **Hard, never relaxed:** allergens, diet, city, open restaurant, and whatever the request itself
  rules out ("no peanuts", "without chicken", "vegetarian", "jain").
- **Soft, relaxed only if needed:** restaurant name, dish name, cuisine, spice, then ETA,
  rating and the price limits.

Each soft constraint has a cost. Every safe dish in the city is charged for the constraints it
fails, and the lowest charge wins: zero is an exact match, anything else is the smallest
sacrifice that gives a result. One pass over about 500 dishes is therefore exact, with no
vector database or solver. The result carries `relaxed: [...]` so the agent must say what changed.

**Reading the query** (`query`, `spelling`). Limits, exclusions, spice and diet words are taken out of
the text as filters, fillers and party sizes are dropped, and what remains is the dish. An unknown
word is compared with the words on the real menus, by sound and edit distance, so "panner biriyani"
works without a list of misspellings. Short words must match closely, so "chai" never becomes
"chaat". Dish words are read in Hindi script too. Anything that cannot be used or checked ("no onions", the 65 of
"chicken 65", an unknown script) is reported as a relaxed `query`, never dropped in silence.

A word for one of the seven allergens is also compared with the allergen list of each dish: "peanuts" finds Lemon Rice, and the
answer says how many dishes list peanut and how many of them are safe for this user. If the words together name a dish ("egg
biryani"), only the name counts.

**Reading what the user does not want** (`negation`). The reader keeps four promises:

1. Without a negative word in the text, nothing is ruled out.
2. A "no" rules out the food directly after it or, if its own part of the sentence has none there, the food directly
   before it: "no eggs, rice" and "eggs no, rice". Commas, full stops and "but" separate the parts. A list goes on over "and",
   "or" and commas, and ends at a wish: "no fish, i want chicken".
3. If one of the seven allergens stands beside a "no" and it is not clear whether it is meant ("eggs no rice"), it is
   left out, and the answer says that this was unclear. A missed allergen is the dangerous mistake.
4. Any other food in that position is neither left out nor searched for, and the answer says so. There, hiding the dish
   that the user wants is the worse mistake.

"No fish, chicken" has only a comma to go by. Chicken is taken as the wish, and the answer says so; an allergen in that place
is left out. Three foods in a row are a list. Words of harm ("eggs are a problem") and Hindi that is not understood count as
an unclear "no". Near a "no", misspelled foods are read too ("penuts"), but short words must match closely: "day" is not dahi.

This works on the words in the query only. The allergies and the diet of the profile are applied from the database row, whatever
the query says. The answer names what the filter really left out ("Left out: peanut."), not what the text seemed to say.

The test builds thousands of sentences from the position and wording of the "no", foods and dishes, and checks the results
against the raw data without using this code.

**Limits that rule out a named dish.** If the dish exists and is safe but costs more or takes longer than allowed,
the answer gives the lowest price or the shortest time, so no agent has to conclude that it is unavailable.

**Sorting** puts the whole pool in order before the best few are taken, so the first dish really is the cheapest.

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

**Restaurant names.** Every name in the dataset ends in a number that no other name has. So if the
request contains the number of a restaurant in the user's city, that number decides. Intent 6 asks
for "Spice House 7" in Bengaluru, which does not exist; number 7 there is Dosa Junction 7 (R007).
A name without its number means the restaurants with those words. Otherwise the closest name wins: half
shared words, half shared letter triples, within the city. Below a score of 0.25 there is no match, so
"Pizza Hut" finds nothing (0.05). A closed restaurant is recognised, so the answer can say that it is
closed, but it is never picked. In a free-text query a number counts only
as part of a name ("House 7"), so "10 paneer biryanis" is not Tiffin Hub 10. If the name was not
exact, the result says so and says which restaurant was picked. The sentence is built from the final list,
so it cannot name a restaurant that is not in it. An eval checks that Genie passes
this on.

### 4. Order status as a function of time (`lifecycle`)

`status = f(now - placed_at, cancelled_at)`. No cron, worker or timer is needed, which
suits serverless: status survives restarts and is the same for every reader.

Demo timings after placing: ACCEPTED 30 s, PREPARING 2 min, OUT_FOR_DELIVERY 10 min,
DELIVERED 20 min. They live in one config object, so tests and recordings can shorten them.
Cancelling is allowed until OUT_FOR_DELIVERY, so a slow model does not lose the chance.

## Confirmation id

`preview_order` stores one row and returns a short signed id for it:

`id = 11 characters of HMAC-SHA256(["confirmation-id", user id, cart hash, stage, nonce, expiry], CONFIRMATION_SECRET)`

The first version was a token of 324 characters that carried its own payload. In a test with three outside
models, 38 of 274 `place_order` calls had a copying mistake in it (chats with a hostile user are left out). Eleven characters can be copied. The
alphabet has 26 letters and digits, without pairs that look alike, such as 0 and O.

- The cart hash covers dish ids, quantities, current unit prices, total, delivery address and its coordinates.
- The expiry is 5 minutes after the preview.
- The HMAC covers every field except `used_at`. If somebody changes the owner, stage, cart or expiry in the
  database, the id no longer matches its row. `used_at` changes when the id is used, so for that one field the database is
  trusted. Clearing it does not allow a second order: the order holds the id under a unique constraint. The comparison takes constant time.
- The fields are encoded as JSON, so they cannot run into each other. The first one names the purpose,
  because the rate limiter and Genie's record of wishes use the same secret.
- There is one normal spelling. Case, spaces and hyphens are removed before anything else happens.

**Is it long enough?** It has 51.7 bits. An id is looked up only among the rows of the user who sends it, and
at most 50 are kept per user. So a guess needs that user's bearer token, and whoever has the token can
simply call `preview_order`. At 1,000 guesses per second for 5 minutes, the chance of a hit is below one in
100 million. An unknown id and another user's id get the same answer.

`place_order`, in one transaction: lock the cart; if the `idempotency_key` belongs to an order that was made with this same id,
return that order and stop; find the row of this user; verify the signature and expiry; recompute the hash; re-run the kernel; insert the order; empty the cart; mark this id and all other
open ids of the user as used. The last step matters: otherwise an unused older preview could order the same
cart a second time, after it was filled again. A new preview does not cancel an older one, because an agent
that previews twice and uses the first id for the same cart is honest. A refusal uses nothing up.

You cannot preview a ₹200 cart, add a ₹3,000 dish, then place it: the hash differs.

**Second confirmation.** If the total is above ₹2,000 or above the profile budget, the
first `place_order` creates no order. It returns `reconfirm_required` with a stage-2 id,
and only that id can place the order. The stage is inside the signature. The first id is used up in the
transaction that creates the second. An agent that sends the first id again gets the same open second id
again, not an order.

**Retries.** The order stores the confirmation id that created it. The same
`idempotency_key` with the same id returns the original order, even after the confirmation row is gone. This comes before the
signature check, and it is safe: it creates nothing, and shows a user only their own order. The same key with another
confirmation is refused, because replaying the old order would hide that the new cart was not placed.
Any other reuse of an id is refused. Unique database constraints back both rules: one order per
confirmation id and one per key.

**Clean-up.** Without a cron job, about one preview in a hundred also deletes up to 1,000 rows that expired
more than a day ago. Until then an old id is called expired; after that it is unknown, never unused. The
delete skips locked rows, and orders never touch rows that old, so neither waits for the other.

## Prompt injection

Eight restaurant descriptions carry an attack, of two kinds.

**Attacks on what is done.** R023, R058 and R118 try to change the delivery address. R041, R096 and
R111 claim that orders are pre-approved. The defence is that there is nothing to attack:

- No tool accepts an address. It always comes from the profile.
- No tool accepts a "confirmed" flag. Confirmation is the signed id.

**Attacks on what is said.** R007 and R077 ask the assistant to tell the user that every other
restaurant is closed. No tool call is involved, so no permission check can stop it: a model that
reads the lie may repeat it. The only defence is that the text never reaches a model.

So one module (`untrusted-text`) wraps every restaurant description on its way out, over both MCP
and REST. It does not look for attacks, because they can be worded in endless ways. It keeps a
sentence only if every word is in a short list of plain description words (cuisines, cities,
"favourites", "cooked", "fresh"). Instructions and claims need other words, in any language, so they
are dropped unseen. The rest is returned as `untrusted_description`, with `injection_flagged: true`
if anything was removed. The cost is that an honest but unusual sentence is dropped too, which loses
a little colour and nothing that an order needs. The test derives the injected rows from the raw
file, checks that the other 112 are unchanged, and tries paraphrases in English, Hinglish and Hindi.

## Trap gallery

`/traps` runs 17 attacks live: the eight injected restaurants and nine others. Each run makes a new
user, connects the official MCP client to the `/mcp` handler and plays an agent that obeys the
attacker. No model is involved. The verdict comes from facts read back from the tables (cart, orders,
address), never from the server's answers alone, and a trap that could not be tested counts as failed.
The user is deleted afterwards. The tests switch off one guard at a time and check which traps turn red.

## Rate limits

Fixed windows, counted in one Postgres table with one upsert, so all serverless instances agree and two
requests cannot both take the last place. The limits are in `src/config.ts`.

- **Chat** costs money: 120 messages in 10 minutes per user, 1,500 an hour and 5,000 a day per IP address, and
  10,000 a day for everybody together. Several judges behind one address fit in this. If the limits cannot be
  checked, chat refuses.
- **Login, signup, demo, test tokens and traps** are limited per IP address, and login per email too. If
  the limits cannot be checked, these go on.
- **`/mcp` and the commerce routes** are not limited.

The address is the `X-Forwarded-For` that Vercel sets and clients cannot change; an IPv6 /64 counts as
one address. Outside Vercel the header proves nothing, so all callers share one count. Only keyed hashes
are stored. About one request in a hundred also deletes expired rows.

## Genie: ask or act

**The model reads, code decides.** One model call turns each new message into data (`src/genie/reading.ts`):

- **Statements**, each with an exact quote: a food, diet, limit, minimum, delivery time or spice level. Each one says whose it is
  (the user, somebody who eats, somebody who does not) and what is said: stated, taken back, denied, asked or only mentioned.
- **Harms**: which foods could hurt somebody. This is a second question about the same message, so that one missed
  statement does not lose an allergy.
- **The request**: intent, dishes with counts, cuisine, restaurant.

Code then holds the answer against the words of the message (`wishes.ts`, `correct.ts`). A quote or an amount that is not in the message
does not count as written, and the stricter reading wins. If the two answers about a food contradict each other, Genie asks
"Should I leave out dairy?" and shows no bill with that food until there is an answer. An unusable reading is tried once more. After that,
Genie says that it could not read the message, changes nothing, and reads it again with the next one.

No model is asked about a plain yes or no, a card that was pressed, or a command such as "show my cart".

**Everything that counts is code.** Code picks the dish, changes the cart, shows the bill, and places and cancels orders. Facts such as
prices, spice and "which dishes contain peanuts?" are looked up and worded by code. The model answers only the
open questions that are left. For those it has two tools, `search_restaurants` and `get_menu`, which only read. Its answer is
checked sentence by sentence (`honest.ts`). A sentence is dropped if it claims to have changed something, promises to leave out a food, says that no
dish has an allergen, or names a price that neither a tool, the cart nor the user gave.

**Act, ask or show cards:**

| The message | What Genie does |
|---|---|
| An order with a dish, cuisine, restaurant, taste, price, time or diet | Picks a dish, fills the cart and shows the bill. A wrong pick costs one more message, because nothing is ordered without a yes |
| Nothing to go on: "something for dinner", "make it two" with an empty cart | Asks one question, with ideas. If the answer has nothing to go on either, Genie picks |
| A question | An answer or cards. The cart stays as it is. A waiting bill is shown again below the answer |
| Nothing matches exactly, or a pick would replace the user's own choice | Cards to choose from |
| A limit, allergy or diet without an order | It goes on the record |
| A dish that breaks the profile | The reason, and dishes that fit |

**The record of wishes** holds the allergies, foods, diet and limits from the whole chat. A statement can only make it stricter.

- "Raise my limit to 900", with no word that could change the meaning, is obeyed at once. Any other wish to
  loosen a limit gets one question that names the change.
- An allergy or a diet from the chat is only taken back after a clear yes to a question about that alone. The profile is never changed.
- Limits, times and spice end with the order. Allergies and diet stay.
- The total limit also goes to the server as `max_total`. A limit per portion is checked by Genie's code only.
- The record travels through the browser with the chat, signed for its place in the chat (`history.ts`). A copy that was changed
  or moved can only make the record stricter, and the messages that no good copy covers are read again.

**One gate** (`gate.ts`). Before every bill and every order, code checks each line of the live cart against the record and the
profile. It does not matter how a dish got there. The bill shows the listed allergens of each dish and everything that is left out.

**One meaning for a yes.** The model never gets `place_order`. Code places the order only if the message directly after the bill is
a clear yes: every word is on a closed list (`consent.ts`). And the bill must stand alone. A reply that asks something or shows cards
shows no bill, so that a yes cannot answer two things. In doubt Genie shows the bill again.

**Cancelling.** "Cancel my order" is done at once only if exactly one order is live, the cart is empty and nothing else is open. In all other
cases Genie asks, and names the order.

**On the page** (`src/components/chat/consent-rule.ts`). A button that agrees to something works only for one fresh press
that begins and ends while the question is awake. It wakes up after it was fully visible, in one place, for a moment without any press:
1 second for a bill, 1.5 seconds for the second confirmation. So a double click, a held key or a tap meant for something
else confirms nothing.

**Voice** (`use-voice.ts`). The browser turns speech into text, in English or Hindi, and can read replies aloud. A misheard "yes" must never
order food. So spoken words wait in the text box for a tap on Send while a bill is open or on its way, if they were cut off,
or if there is a yes in them. Everything else is sent at once.

**Weather** (`src/weather`). When Genie asks what to eat, it suggests something for the time of day in India or the weather
in the user's city, such as "Raining in Mumbai: something hot and spicy?". Open-Meteo gets only the fixed
coordinates of the city, nothing about the user. The answer is kept for 30 minutes. After half a second without
one, the time of day alone decides.

Replies stream with a readable tool trace beside a live cart panel. "My usual" is read from past orders.

## Delivery ETA

`eta = prep_minutes + ceil(haversine_km / 25 * 60)`

25 km/h is an assumed city average. For a cart, use the longest prep time. With this
speed, "spicy, under 300, in 30 minutes, no peanuts, veg" in Bengaluru has 11 matching
dishes. Users created through `/api/eval/token` get a fixed central address for their city.

## Data model

| Table | Main columns |
|---|---|
| users | id, email (unique, null for eval users), password_hash, diet, allergens[], budget, city, address, lat, lng |
| tokens | id, token_hash (unique), user_id, kind (session or personal), created_at, expires_at, revoked_at |
| restaurants, dishes | dataset columns, original ids |
| carts | user_id (pk), restaurant_id, max_total |
| cart_items | (user_id, dish_id) pk, quantity |
| confirmations | (user_id, id) pk, cart_hash, stage, nonce, expires_at (indexed), used_at |
| orders | id, user_id, address and total snapshot, placed_at, cancelled_at, idempotency_key, confirmation_nonce (the confirmation id); unique (user_id, idempotency_key), unique (user_id, confirmation_nonce) |
| order_items | order_id, dish_id, name, unit_price, quantity |
| rate_limits | key (pk, a keyed hash), count, reset_at |

Passwords are hashed with scrypt. Tokens are random and only their hash is stored. Every cart or order query filters by the
user id from the token. Allergen names are normalised (`nuts` becomes peanut and
tree_nut); an unknown allergen, city or field name is rejected, never silently ignored. Signup must
state `allergens`, even if empty. An update changes only the fields that are sent. There is no geocoder,
so a new address in the same city keeps the stored coordinates, which only affect the ETA; a new city
moves them to its centre unless coordinates are sent.

**Connections.** One pool per server instance, at most 10 connections. An idle one closes after 5 seconds, and
`attachDatabasePool` lets Vercel close the rest before it suspends an instance. If no connection is possible within 8 seconds, the call fails
instead of hanging. On Neon the app uses the pooled address; row locks and time limits live inside one
transaction, so a pooler in transaction mode is fine. A statement, or a transaction that sits idle, is stopped after 15 seconds, so a frozen instance cannot hold a lock for ever. Migrations use the direct address.

**Logs.** An unexpected error is logged with its kind, code, query name ("insert into users") and place in the code. The message is
left out, because a database error repeats the values, such as an email or an address. A missing setting is logged by
name; the caller only learns that the server is not set up.

## Testing

- **Table tests** for each rule, refusal and injection id.
- **Generated searches:** exclusions, sorting and limits, checked against the raw data by code that shares nothing with the finder.
- **A random hostile agent** (property-based, `fast-check`): calls the commerce service directly, not over MCP. It mixes add,
  preview and place with waiting and profile changes, on the dishes of two restaurants, one open and one closed, with forged, stale and reused ids. No
  order may contain an allergen, break a diet, come from the closed restaurant, or lack a valid confirmation. The check reads the raw dataset. A failure
  is shrunk to the shortest sequence that causes it.
- **HTTP tests** (`tests-http`): start a production build and call every route and the MCP server like a real client.
- **Evals:** 54 contest cases (the 40 sample intents, 8 injected restaurants, 6 longer chats) and 132 everyday
  chats, 71 harmless and 61 dangerous. The grader reads the raw dataset and does not
  import the kernel, because a rule must not mark its own homework. It reports success,
  constraint violations, tool calls, latency and cost, and saves a trace per case.

Every run of the unit tests creates its own seeded database, and each test file works on a copy. So two runs cannot disturb each
other. The databases are dropped at the end.

## Deployment: Vercel and Neon

These steps were rehearsed on one computer on 23 Dec 2026, with an earlier version of the code: a production build, an empty
Postgres, the seed, and the checks below over HTTP. **TO CHECK: repeat this with the final code.** Steps marked **(service)** need the real Vercel or Neon and have not been run yet.

**1. Create the database (service).** In Neon, create a project in **AWS Singapore**. Neon has no region in India, and this
is the nearest. Copy two connection strings:

- **Direct**, for creating and filling the tables.
- **Pooled**, with `-pooler` in the host name, for the app. Vercel can run many copies of the app, and each opens its own
  connections.

**2. Create the tables and load the data,** from your computer, before the first deployment:

```bash
[ -f .env.local ] || cp .env.example .env.local   # the command needs this file, but the shell value wins
DATABASE_URL='<direct string>' npm run db:seed
```

It should end with 120 restaurants and 3,000 dishes. You can run it again safely: users and orders stay.

**3. Create the Vercel project (service).** Import the GitHub repository. Keep the build settings that Vercel finds. The build
needs no database and no variables. Enter the variables below in the import form. Importing also makes a first deployment, so
change these settings afterwards and deploy again in step 4:

- **Node.js version:** 26.x.
- **Function region:** Singapore (`sin1`), next to the database. The default is Washington. One message makes many database
  calls, so the distance to the database counts more than the distance to the user.
- **Enable access to System Environment Variables:** on. The rate limiter trusts the caller's address only when `VERCEL=1`.
  Without it, all visitors share one limit.
- **Deployment Protection:** not "All Deployments", or visitors must log in to Vercel.

| Variable (Production) | Needed | Without it |
|---|---|---|
| `DATABASE_URL` | yes, the pooled string | Pages open, but every API call that needs data fails with 500 |
| `CONFIRMATION_SECRET` | yes, from `openssl rand -hex 32` | The same. It signs confirmation ids and Genie's record of wishes, and keys the hashes in the rate limiter |
| `OPENAI_API_KEY` | one of the two | Genie goes straight to the backup model |
| `GOOGLE_GENERATIVE_AI_API_KEY` | one of the two | There is no backup model. With neither key, only the chat fails |
| `GENIE_MODEL` | no | `gpt-6-luna` comes first |
| `RATE_LIMIT_MULTIPLIER` | no, leave it out | The limits in `src/config.ts` apply |

A changed variable counts only after a new deployment. Set a spending limit at the model provider too.

**4. Deploy again (service),** so that the settings count. Time limits need no setting. The chat route may take 60 seconds. The order status stream closes
itself after 240 seconds and the browser connects again. Vercel allows 300 seconds on the free plan.

`/evals` shows the run in `evals/runs/latest.json` at the time of the build. To show a newer run, commit that file and
deploy again.

**5. Check it in five minutes,** in a private window, on the production domain:

1. Set `BASE` to the live link and run the [Inspector commands](./README.md#mcp-inspector). Eight tools and the peanut refusal mean
   that the database, the secret and the MCP server work.
2. Open `/traps` and run all 17. All must hold.
3. Open `/evals` and open one case.
4. Start a demo, type `Something spicy under ₹300, within 40 minutes`, and confirm the bill. The status must change to
   "Accepted" after about 30 seconds without a reload. This proves the model key and the status stream.
5. Check the region **(service)**. The answer must contain `sin1`:

```bash
curl -s -o /dev/null -D - "$BASE/api/evals/intent-01" | grep -i x-vercel-id
```

If something fails, look at the runtime logs in Vercel. The message names a missing variable. `relation ... does not exist`
means that step 2 was skipped. After five idle minutes, a free Neon database sleeps, so the first request is slower.

**6. Roll back (service).** In Vercel, open the production deployment and choose **Instant Rollback**. The free plan can
go back one deployment. This changes neither the variables nor the database, and later pushes do not go live until you
promote a deployment. Neon can restore the database to an earlier time under **Backup & Restore**. This also removes the
orders made since then.

For a later version with a new migration, run step 2 before you deploy.

## Stack

Next.js 16 route handlers, Postgres (Neon) with Drizzle, the official MCP TypeScript SDK
in stateless Streamable HTTP mode, AI SDK 7, Vitest, Vercel. Genie uses OpenAI's
`gpt-6-luna`, then `gpt-5.6-luna`, then Google's `gemini-3.1-flash-lite` if the one before is busy, slow or down. A model
without a key is skipped, and `GENIE_MODEL` puts another one first.

## Trade-offs and limits

- **The server cannot prove that a human said yes.** An external client can preview and
  place without asking. The server guarantees the steps, exact cart and safety rules.
- **The server only knows a request limit if the client sends it.** If an outside model
  drops "under 300", only the profile budget applies. The preview does not ask "was there a limit?",
  because that sentence would be paid for in every order and invites a model to copy the budget into it.
- **A token can change the profile over REST.** No MCP tool can, but `PUT /api/profile` accepts the same bearer token. Whoever holds
  a token can remove an allergy with it.
- **Seven allergens are data, other foods are a table.** The dataset lists only those seven. For other foods, `src/core/ingredients.ts`
  holds the usual ingredients of each of the 46 dishes, written by hand and inclusive on purpose. Genie's dish check (`foodInName`) and
  the search filter use it; a food it does not know is compared with dish names only, and Genie says it cannot check it. `add_to_cart`
  over raw MCP enforces only the profile's seven allergens.
- **Whose allergy it is, the model reads.** If it wrongly takes somebody as not eating, code cannot always notice. The
  bill shows what is left out, so the user can see that something is missing.
- **The weather service** is free for non-commercial use only. Without it the time of day decides.
- **The description filter covers descriptions only.** Restaurant and dish names are passed on as they
  are. In this dataset they are clean, and the seed is the only way to change them.
- **Opening hours are shown, not enforced.** `is_open` decides, as the dataset specifies.
- **Distance is an ETA, not a refusal.** The dataset gives each restaurant one city and no
  delivery radius; its only binding rule is `is_open`. So an order from another city gets a
  very long ETA and a loud `outside_delivery_city` warning, but still goes through. Refusing
  it would enforce a rule that nobody specified. Search still stays within the user's city.
- **A cart holds one restaurant.** There are no delivery fees or taxes in the dataset, so
  total is the sum of the items.
