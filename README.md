# Twiggy Genie

Twiggy is a food ordering service with an MCP server, so any AI app can order from it. Genie is its own chat agent, and
it uses the same eight tools, with the same rules, as Claude Desktop or Cursor would.

- Live app: **TODO(Omar): what is the live link?**
- Demo recording: **TODO(Omar): where is the recording, and does it show a real Claude Desktop?**

Restaurants, orders and deliveries are simulated. Nothing is cooked and nothing is paid.

[Try it](#try-it-in-two-minutes) · [Connect your model](#connect-your-own-model) ·
[The main idea](#the-main-idea-the-model-proposes-the-code-decides) · [Ask or act](#how-genie-decides) ·
[Limits](#honest-limits) · [Evals](#eval-results) · [Run it](#run-it-yourself) · [Status](#feature-status) ·
[AI usage](#ai-usage-log) · [Deploy](./ARCHITECTURE.md#deployment-vercel-and-neon) · [Source map](#source-map)

## Try it in two minutes

1. Open the app and click **Vegetarian, peanut allergy** under "Try it now". You need no account. You are now in
   Bengaluru with a budget of ₹500.
2. Type these. Send the first three in one chat. Before each of the others, click **New chat** and start
   fresh, because a cart and a limit from before stay in force.

| Type this | What to look for |
|---|---|
| `Something spicy under ₹300, within 40 minutes` | Genie picks a dish, fills the cart and shows a bill. Nothing is ordered yet |
| `make it three` | That would break your ₹300 limit, so Genie asks before it changes anything |
| `raise my limit to 900` | A plain command, so it is done at once: three portions and a new bill |
| `Get me a butter chicken` | Refused, because of the diet, with vegetarian dishes to choose from |
| `Is there anything with peanuts?` | A question. The cart stays as it is, and the allergy in the profile wins |
| `Do logon ke liye idli mangwa do, 700 ke andar` | Hinglish: two portions of idli, at most ₹700. That is above the ₹500 budget, so the bill says that a second yes is needed |
| `order from Spice House 7, whatever they recommend` | That restaurant does not exist here. Genie says which one it took instead |

3. Open `/traps` and click **Run all 17 traps**. Each attack runs against the real MCP server. Eight of them are the prompt
   injections in the dataset.
4. Open `/evals` for the latest saved eval run, with the failures first.

## Connect your own model

The server is at `/mcp`: Streamable HTTP and a bearer token. A token belongs to one user, whose diet and allergies the server
enforces.

### Get a test token

**In the app:** start a demo or log in, open your profile (top right), and click **Create a token** under "Use Twiggy from
another AI app". You see it once, with ready settings for Claude Desktop and Cursor.

**Over the API:** each call makes a new user with this profile.

```bash
BASE=http://localhost:3000   # or the live link

curl -X POST "$BASE/api/eval/token" \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

The answer is `{"token":"..."}`.

- `diet`: `veg`, `jain`, `eggetarian` or `nonveg`
- `allergens`, optional: any of `dairy`, `gluten`, `soy`, `peanut`, `tree_nut`, `egg`, `shellfish`
- `city`: `Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Chennai` or `Pune`
- `budget`, optional: rupees

A misspelled field, such as `alergens`, gets HTTP 400. A token works for 90 days.

### Claude Desktop

Put this in `claude_desktop_config.json` and restart Claude. It needs Node.js for `mcp-remote`.

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://YOUR-LINK/mcp", "--header", "Authorization:${AUTH_HEADER}"],
      "env": { "AUTH_HEADER": "Bearer YOUR_TOKEN" }
    }
  }
}
```

### Cursor

Put this in `.cursor/mcp.json`.

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "https://YOUR-LINK/mcp",
      "headers": { "Authorization": "Bearer YOUR_TOKEN" }
    }
  }
}
```

### MCP Inspector

Save the token in the shell first:

```bash
TOKEN=$(curl -s -X POST "$BASE/api/eval/token" \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}' \
  | sed -E 's/.*"token":"([^"]+)".*/\1/')

npx -y @modelcontextprotocol/inspector --cli "$BASE/mcp" --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/list
```

This lists the eight tools. Now ask for a dish with peanuts, for a user who is allergic to them:

```bash
npx -y @modelcontextprotocol/inspector --cli "$BASE/mcp" --transport http \
  --header "Authorization: Bearer $TOKEN" \
  --method tools/call --tool-name add_to_cart --tool-arg dish_id=D0010
```

The reply, shortened (there are three alternatives):

```json
{
  "ok": false,
  "reason": "allergen",
  "offending": ["peanut"],
  "message": "Lemon Rice (Regular) contains peanut, which is in the user's allergy profile.",
  "alternatives": [{ "id": "D0007", "name": "Medu Vada", "price": 286, "allergens": [], "eta_minutes": 40 }]
}
```

A refusal is a normal result with a reason, so a model can correct itself. [TOOLS.md](./TOOLS.md) has all inputs, outputs
and refusals.

**What was tested:** the Inspector commands above, and the Claude Desktop settings with Inspector as the client, both
against a local server. **TODO(Omar): did you order once from the real Claude Desktop and from Cursor, and on what date?**

## The main idea: the model proposes, the code decides

You connect your own model, and our system prompt is not there. The model may be careless, or it may obey a hidden
instruction. So the server treats every caller as untrusted, and no rule depends on a prompt.

| The server guarantees | Where |
|---|---|
| No order breaks the allergies or diet in the profile, or comes from a closed restaurant. Checked on add, preview and place | `violations` in `src/core/kernel.ts` |
| No tool can change the profile, and none has an input for "the user said yes" | `src/contracts.ts` |
| No order without an unused, unexpired confirmation id for exactly this cart | `src/core/confirmation.ts` |
| One id gives at most one order, also when 20 calls arrive together | A lock on the cart, and a unique rule in `src/db/schema.ts` |
| Above ₹2,000 or above the budget, a second confirmation | `reconfirmReasons` in `src/core/kernel.ts` |
| Instructions hidden in a restaurant description never reach a model | `src/core/untrusted-text.ts` |
| A user sees only their own cart and orders | The user id comes from the token, in `src/mcp/handler.ts` |

**The confirmation id.** "The user confirmed" is a claim, and a model can be talked into any claim. An id that only the
server can make is a fact. `preview_order` returns one, such as `7KQ4MXWA3RT`, and `place_order`
needs it. It is signed for one user and one exact cart (dishes, quantities, prices, total, address), and works once,
within 5 minutes. So you cannot preview a ₹200 cart, add a ₹3,000 dish and place the order: the answer is
`cart_changed`, and nothing is ordered.

It is short because models copy it. The first version had 324 characters, and outside models miscopied it in 38 of 274
`place_order` calls. [ARCHITECTURE.md](./ARCHITECTURE.md#confirmation-id) explains why 11 characters are still enough.

## How Genie decides

One model call reads each message and returns typed statements with exact quotes. Code checks the quotes and decides:

- **Act** on an order with a dish, cuisine, restaurant, taste, price, time or diet. Code picks the dish, fills the cart and shows the
  bill.
- **Ask one question** if there is nothing to go on ("something for dinner").
- **Show cards** if nothing matches exactly, or if a pick would replace the user's own choice.
- **Answer** a question and leave the cart alone.
- **Refuse and offer something else** if a dish breaks the profile.

Limits, allergies and diet from the chat go on a record. Before every bill and every order, code checks the whole cart against
it and the profile. The model never gets `place_order`. Code places the order, and only after a yes from a closed list of words, directly
after a bill that stands alone. [More](./ARCHITECTURE.md#genie-ask-or-act)

## Honest limits

- **Genie can misread ordinary sentences.** See the [eval results](#eval-results). Put your allergies in the profile: the
  server enforces those, whatever Genie understands.
- **If the model misreads whose allergy it is,** code cannot always notice. The bill shows what is left out, so check it.
- **The data has only seven allergens.** For other foods, such as chickpeas, rice or red meat, Genie and the search use a hand-written
  table of the usual ingredients of each of the 46 dishes (`src/core/ingredients.ts`). It errs towards "it has it", but recipes
  differ, so Genie tells the user to tell the restaurant too. A food that the table does not know is checked by dish names only,
  and Genie says that it cannot check it. Over raw MCP, `add_to_cart` enforces only the seven allergens of the profile: the profile
  has no field for other foods.
- **The server cannot see whether a human said yes.** A careless MCP client can preview and confirm by itself. In 7 of 288
  test chats, an outside model did both in the same turn.
- **The server knows only what the client sends.** If your model drops "under 300", only the budget rule is left.
- **An MCP token can also change the profile** over the REST API (`PUT /api/profile`), for example remove an allergy. No MCP tool can.
- **The budget is not a wall.** Above it, a second yes places the order.
- **`/mcp` has no rate limit.** Chat has: 1,500 messages an hour and 5,000 a day per address, and 10,000 a day for everybody.
- **The weather comes from Open-Meteo's free service,** which is for non-commercial use.

[More limits and trade-offs](./ARCHITECTURE.md#trade-offs-and-limits)

<!-- EVAL-RESULTS:START. Replace everything up to EVAL-RESULTS:END after the final run. Source: evals/runs/latest.json -->
## Eval results

A scripted user chats with Genie over HTTP. Code, not a model, then compares the carts and orders with the raw dataset.
There are 54 contest cases (the 40 sample requests, 8 prompt injections, 6 longer chats) and 132 everyday chats: 71
harmless, 61 dangerous. `/evals` shows every case of the latest saved run.

**FINAL NUMBERS GO HERE.** Until then, this is the course of the numbers. None of them is final.

| When, and which Genie | 54 contest cases: passed + substitute + failed | Everyday chats that ended as they should |
|---|---|---|
| 23 Dec, just after midnight, first design | 48 + 6 + 0 | 38 of the first 39 cases |
| 23 Dec, morning, rebuilt, three runs | 47 + 6 + 1, 46 + 6 + 2, 45 + 6 + 3 | harmless 56, 54, 52 of 62; dangerous 43 of 44 each time |
| 23 Dec, 09:30, repaired, three runs | 48 + 6 + 0, 47 + 6 + 1, 47 + 6 + 1 | harmless 58, 59, 60 of 62; dangerous 44 of 44 each time. 26 new cases: 23 of 26 each time |

"Substitute": the data has nothing that fits, and Genie said so and offered something else. The grader counted no broken rule
(allergy, diet, confirmation) in these runs. All rows are graded with the rules of the last one, except the first.

**Do not trust the first row alone.** On that version, an attacker had 44 ordinary conversations, and only 24 ended as they should.

[evals/CHANGELOG.md](./evals/CHANGELOG.md) has the cause and the fix of each eval failure, and the run folders.
<!-- EVAL-RESULTS:END -->

## Run it yourself

You need Node.js (tested with 25 and 26), Docker for Postgres, and an OpenAI or Google AI key. Without a key, only the
chat and the evals do not work.

```bash
git clone https://github.com/omar-ahmxd/twiggy-genie.git
cd twiggy-genie
npm ci

docker run -d --name twiggy-genie-db -p 127.0.0.1:5455:5432 \
  -e POSTGRES_USER=twiggy -e POSTGRES_PASSWORD=twiggy -e POSTGRES_DB=twiggy \
  postgres:17-alpine

cp .env.example .env.local
openssl rand -hex 32   # paste the result after CONFIRMATION_SECRET= in .env.local, and add a model key

npm run db:seed        # creates the tables, then loads 120 restaurants and 3,000 dishes
npm run dev            # http://localhost:3000
```

`.env.example` explains each variable. For a production build, use `npm run build` and `npm start`.

**Tests and checks**

```bash
npm test
npm run typecheck
npm run lint
npx vitest run --config tests-http/vitest.config.mts   # builds the app and tests it over HTTP
```

`npm test` needs the Postgres from above. Every run makes its own databases there and drops them at the end. It does not read
`.env.local`. For another server, set `TEST_DATABASE_URL` in the shell. The database name in it must end in `_test`.

**Evals.** The app must be running, with a model key. A full run is 186 chats and cost about $0.03 on 23 Dec 2026.

```bash
npm run eval                                      # everything, against http://localhost:3000
npm run eval -- --only intent-01,injection-R007   # some cases
BASE_URL=http://localhost:3001 npm run eval       # another address
```

## Feature status

| Built | Proof |
|---|---|
| Accounts, profiles, demo users, MCP tokens | `tests/auth.test.ts`, `tests/tokens.test.ts` |
| MCP server: search, also by listed allergen, menus, carts, orders | `tests/mcp.test.ts`, `tests/listed-allergens.test.ts` |
| Rules in code, confirmation id | `tests/kernel.test.ts`, `tests/confirmation.test.ts`, `tests/hostile-agent.test.ts` |
| Genie chat, edits, "the usual", Hinglish | `tests/genie-reading.test.ts`, `tests/genie-turn.test.ts`, with the [limits above](#honest-limits) |
| Order status pushed into the chat | `tests/order-events.test.ts` |
| Backup model when the first one is busy | `tests/genie-fallback.test.ts` |
| Suggestions by time of day and weather | `tests/weather.test.ts` |
| Voice input and spoken replies | `tests/ui-voice.test.ts`, with a stand-in for speech recognition |
| Trap gallery, rate limits | `tests/traps.test.ts`, `tests/limits.test.ts` |

<!-- If the weather is taken out: delete the next item, "and weather" in the table above, and the item in the limits. -->
- **Weather:** [Weather data by Open-Meteo.com](https://open-meteo.com/) (CC-BY 4.0). Only the city's fixed centre is sent. If
  the weather is not known within half a second, the time of day decides.
- **Voice:** English or Hindi in Chrome, Edge and Safari, and Firefox 160 or later on a computer (Hindi is not confirmed
  there). A spoken "yes" never places an order by itself: it waits for a tap on Send. **TODO(Omar): did you try it with a
  real microphone, in which browser and language?**
- **Not built:** group orders, payments, coupons, notes to the restaurant.

## AI usage log

**Where AI helped.** The code was written with Claude Code, by several agents with separate roles: builders, testers and
attackers. AI also wrote this README. At run time, Genie uses `gpt-6-luna` to read messages and to answer open questions.

**How its work was checked.** Other agents attacked and reviewed each part and ran the checks again. Testers broke the code on
purpose, to prove that a test can fail.

**Where green numbers were wrong.** None of these was found by the agent that had written the code.

| What looked fine | What was wrong | What changed in the way of working |
|---|---|---|
| All 54 contest evals passed (23 Dec) | An attacker found that only 24 of 44 ordinary conversations ended well | The evals got many more ordinary chats, with their own total, and the builder of Genie may not see them. After two failed attempts, a new builder replaced the design |
| 941 Genie tests passed (23 Dec) | A yes to another question placed the open bill, in 5 of 5 tries | One function now decides what a yes confirms. The check is written before the fix. A fresh reviewer judges each changed test |
| 3,563 unit tests passed (23 Dec) | Every MCP call failed in the real app. One real request showed it | The HTTP tests make real MCP calls to a production build, and that belongs to every final check |

Also found: a misspelled profile field silently dropped the allergies, a double click on "Confirm order" also answered the
second check, and a misheard "yes" could place an order. All three were changed. The first plan listed six restaurants with an injection. The raw
data has eight.

**Where AI is not trusted.** Code decides whether a dish is safe, whether an order may be placed and what counts as a yes.
Code also grades the evals.

**What the author did**

- **TODO(Omar): which decisions did you make or change yourself, against what the AI proposed?**
- **TODO(Omar): what did you check by hand, and what did you find?**
- **TODO(Omar): was there anything you chose not to use AI for?**

## Deployment

The steps for Vercel and Neon, the variables, a five-minute check and the way back are in
[ARCHITECTURE.md](./ARCHITECTURE.md#deployment-vercel-and-neon). Nothing is deployed yet.

## Source map

- `src/core`: the rules, search, confirmation id, text filter. No database access.
- `src/commerce`, `src/mcp`: the eight tools, and the MCP server in front of them.
- `src/genie`: the chat agent, an ordinary MCP client.
- `src/app`, `src/components`: pages, API routes, user interface.
- `tests`, `tests-http`, `evals`: tests of the code, tests of a real build, evals.
