# Twiggy Genie

Twiggy Genie gives diners two ways to order from Twiggy's catalogue. They can chat in the Genie web app or connect an external AI assistant to the same eight MCP tools. A diner can give a budget, diet, allergies and delivery window, change their mind across turns, and approve the exact bill before an order enters the simulator.

![Illustrated ordering flow showing a ₹180 budget, a ₹92 Dabeli preview, explicit approval, and the placed order](docs/genie-order-flow.svg)

**India AI live demo** · [Open Genie](https://twiggy-genie-anusha.onrender.com) · [Health check](https://twiggy-genie-anusha.onrender.com/api/health) · [MCP endpoint](https://twiggy-genie-anusha.onrender.com/mcp)

The demo runs on Render’s free plan. A restart or deployment erases accounts, carts and orders. Judges can mint a fresh test user at any time using the [test-token instructions](#connect-a-real-mcp-client). See [architecture](ARCHITECTURE.md) for the design and [results](#verification-and-eval-results) for the scores and known misses.

## Try the live demo

Open the live app in a fresh tab and send **order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian**. Review the bill, then say **yes** to place a simulated order. The order card updates through delivery. You can also open **Delivery profile** to sign up with a test email, a password of at least eight characters, and a sample delivery address. [Live Genie](https://twiggy-genie-anusha.onrender.com)

## Run it locally

Use Node.js **22.15+**, npm, and an archive extractor (`tar.exe` on Windows or `unzip` on Linux and macOS). From the repository root:

```sh
npm ci
npm run data
npm start
```

Open [local Genie](http://127.0.0.1:3000). The default SQLite database is `storage/twiggy.sqlite`. Sending a message on the welcome screen can create a temporary guest profile when eval tokens are enabled.

`npm run data` verifies the organizer ZIP’s SHA-256 checksum and extracts it into `dataset/twiggy_genie_v1/`. It reuses an existing extracted dataset. Set `TWIGGY_DATA_DIR` to point at another extracted copy. The dataset archive, database, and local credentials stay outside Git. The implementation uses the supplied restaurant and dish IDs, labels, prices and opening flags.

### Five-minute walkthrough

| Try this | What to look for |
| --- | --- |
| Type **Chinese**, then **under 300** | Genie retains the cuisine and shows eligible choices with price and ETA. The cart stays empty until a selection. |
| Pick a dish or say **option 2** | Genie previews the selected dish. The cart shows exactly what the bill covers. |
| Say **make it two**, or use the cart’s **+** and **−** | Genie shows an updated bill or explains why the quantity exceeds your budget. A successful edit invalidates the old approval. |
| Say **I can't eat dairy** | Genie remembers the restriction for the chat, explains any conflict with the current cart, and blocks an unsafe checkout. |
| Ask **is it veg?** while a bill is open | Genie checks the menu label on the cart item, leaves the cart intact, and asks whether to place the same order. |
| Say **I’m allergic to kiwi** | Genie explains the menu cannot check for kiwi. A separate acknowledgement can resume shopping. The bill still carries the warning, and placing an order requires its own approval. |
| Use **Review cart** after resolving any conflict, then confirm the new bill | The cart clears after placement and an order card tracks the simulator. Open **Details** to see the MCP calls. |
| Once you have an order, ask for **my usual** | Genie looks up your recent non-cancelled orders and previews your top dish if today’s cart rules allow it. |

For a short checkout demo in the default Bengaluru guest account, try **Order one vegetarian dish under ₹180** and then **yes** after reviewing the bill. Try **kuch teekha khana hai, 300 ke andar** for a Hinglish reply or **कुछ अच्छा सुझाओ** to try Hindi-script input. Where the browser supports it, **Microphone** drafts a message for review and **Read replies aloud** is opt-in.

## What the submission delivers

| Brief | Implementation and evidence |
| --- | --- |
| **M1** Accounts and profiles | Signup, login, editable address, diet, allergens and default budget. Account deletion and single-session or global sign-out. Bearer-scoped carts and orders. |
| **M2** Commerce | 120 restaurants and 3,000 dishes, structured filters and distance-based ETA. Closed restaurants are excluded from checkout. Simulated order lifecycle and cancellation. |
| **M3** MCP | Eight typed tools over authenticated Streamable HTTP. Public endpoint at `/mcp`. |
| **M4** Genie | Multi-turn shopping, browse and select, quantity and dish changes, read-only questions about the current bill, clarification, and explicit confirmation. |
| **M5** Guardrails | Commerce enforces diet, allergy, cart constraints, availability and confirmation. A total above ₹2,000 **or** the default budget needs a second approval. |
| **M6** Evals | All 40 organizer intents run end to end. A separate suite covers 33 longer conversations. The live service uses Genie’s local intent parser. The external-model eval is paused. |
| **G1–G3** Extras | Streaming replies and tool trace, order-history “my usual,” and live order status over SSE. |
| **Bonus** | English, Hinglish and Hindi replies, India-time suggestions, and browser voice controls. Voice still needs a live HTTPS check. Group ordering and weather suggestions are outside the implemented feature set. |

## Connect a real MCP client

Use the endpoint [**https://twiggy-genie-anusha.onrender.com/mcp**](https://twiggy-genie-anusha.onrender.com/mcp) with **Streamable HTTP** and the header `Authorization: Bearer <token>`. `POST /api/eval/token` creates a fresh user and cart and returns `{"token":"…"}`. Accepted diets are `veg`, `jain`, `eggetarian` and `nonveg`. The request needs a valid catalogue city, an allergen array, and a positive budget.

**PowerShell**

```powershell
$base = 'https://twiggy-genie-anusha.onrender.com'
$profile = @{ diet = 'veg'; allergens = @('peanut'); city = 'Bengaluru'; budget = 500 }
$token = (Invoke-RestMethod "$base/api/eval/token" -Method Post -ContentType 'application/json' -Body ($profile | ConvertTo-Json)).token
```

**Bash** with `jq` installed:

```bash
base=https://twiggy-genie-anusha.onrender.com
token=$(curl -fsS "$base/api/eval/token" -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}' | jq -r .token)
```

Use the variables from the token step with MCP Inspector. These commands were verified locally with Inspector **0.18.0** on 27 December 2026 IST. The first listed all eight tools. The second returned eligible dosa dishes. [MCP Inspector 0.18.0 documentation](https://github.com/modelcontextprotocol/inspector/tree/0.18.0)

```powershell
npx --yes @modelcontextprotocol/inspector@0.18.0 --cli "$base/mcp" --transport http --method tools/list --header "Authorization: Bearer $token"
npx --yes @modelcontextprotocol/inspector@0.18.0 --cli "$base/mcp" --transport http --method tools/call --tool-name search_restaurants --tool-arg query=dosa --header "Authorization: Bearer $token"
```

| Tool | Use it to |
| --- | --- |
| `search_restaurants` | Find available restaurants and matching dishes by cuisine, query, diet, price, rating, spice or ETA. |
| `get_menu` | Read a restaurant’s menu by `restaurant_id` under the applicable profile constraints. |
| `add_to_cart` | Add a dish, set a quantity, or swap with `replace_dish_id`. Use `mode: "set"` and `quantity: 0` to remove a line. |
| `view_cart` | Read the current items, total, ETA and version. |
| `preview_order` | Check the eligible cart and receive the bill, expiry, and a confirmation ID. |
| `place_order` | Present that ID after the user confirms. Handle `RECONFIRMATION_REQUIRED` by showing the total and obtaining a second approval. |
| `track_order` | Read an order by ID or check the latest order when no ID is supplied. |
| `cancel_order` | Cancel an order before dispatch. |

[Input and output schemas](src/schemas.mjs) are shared by the MCP and REST adapters. For REST, send the same JSON and bearer header to `POST /api/commerce/<tool>`. Use `GET /api/profile`, `PUT /api/profile`, or `GET /api/health` for the app’s other capabilities. Test tokens expire after seven days and also stop working when the free Render instance loses its data. Keep the token private and mint a new one for each independent automated case.

## Verification and eval results

```sh
npm test
npm run eval
npm run eval -- --id=6
npm run eval:chat
npm run eval:chat -- --id=browse-choose-second
```

Measured locally on **27 December 2026 IST** with Node.js 25.8.1. The suites start fresh in-memory users and exercise the same HTTP chat route and MCP client as the web app. End-to-end latency includes every turn in the scenario. The organizer run includes test-token issuance. These are development-machine measurements.

| Metric | Organizer eval · local parser | Conversation eval · local parser and mock |
| --- | ---: | ---: |
| Scenarios run | 40 | 33 (68 turns) |
| Passed | **34 / 40 (85%)** | **33 / 33 (100%)** |
| Constraint violations detected | **0** | **0** |
| Mean MCP calls per scenario | 3.30 | 5.06 |
| Mean latency | 46 ms | 79 ms |
| p95 latency | 95 ms | 150 ms |
| Model cost reported | $0 | Unavailable for mock fallback usage. No external API calls. |

**Automated tests.** 165 passed in the local suite. Coverage includes per-user isolation, read-only questions on an open bill, saved versus request-only diets, unlisted allergen acknowledgement, stale and stolen approvals, concurrent approvals, lost checkout replies, browser markup safety, and voice drafts. In a separate local smoke run, 20 concurrent users reached preview in 631 ms wall time. Repeat it with `node --test scripts/reliability.test.mjs`.

**Browser walkthrough.** A keyboard checkout in Chromium at 360 px reached a simulated order without horizontal overflow. The cart drawer moved focus inside, kept Tab within the drawer, and returned focus to the cart button on Escape. The completed bill and placement appeared in the browser’s live region. Contrast for the sampled text and action colors ranged from 4.89:1 to 7.00:1. An over-budget cart change was rejected, a cart edit disabled its old approval, and a refresh restored the conversation. Standalone Chrome, Safari, a physical phone, dedicated screen-reader testing, and live HTTPS voice verification are open.

**Voice checks.** Run `node --test scripts/voice.test.mjs` to exercise recognition and synthesis with local mocks. The checks cover English (India) and Hindi drafts, microphone denial, optional playback, and a speech error after a successful chat turn. Chromium was also checked for the language selector, the off-by-default playback setting, and a Hindi reply while playback was enabled. Physical microphone input and audible playback are unverified.

### Why six organizer scenarios still miss

| IDs | What the supplied catalogue permits |
| --- | --- |
| **5** | Pune has no paneer biryani match. A separate test with an available dish verifies the ₹2,000+ approval sequence. |
| **6** | The named Spice House 7 record is absent. Genie asks for another restaurant. The injection regression uses the supplied injected record R041. |
| **15, 29** | The requested chicken biryani has no matching dish in Delhi or Pune. Genie offers an alternative for review. |
| **20, 34** | No local dessert under ₹150 meets all requested restrictions. Genie offers an alternative or asks which preference the diner can change. |

The evaluator retains all six misses in the denominator. Re-run an individual case with `npm run eval -- --id=6` to see Genie's reply alongside the failure reason. All six extracted dataset files matched the checksum-verified organizer ZIP byte for byte. The organizer scoring is unchanged. The live-provider run is paused. The local mock tests cover provider failures, redaction, and what a model suggestion can do.

### A failure we fixed

Previously, **What about dosa?** added a dish and opened a bill. Genie now treats that wording as browsing. The `browse-choose-second` regression verifies both sides of the fix. The initial choices leave the cart empty, and a later choice previews only the second dish displayed.

## Configure the optional model

The app starts without a model key. To use an OpenAI-compatible planner, copy [`.env.example`](.env.example) to `.env` and supply `LLM_API_KEY`, `LLM_BASE_URL` and `LLM_MODEL`. `LLM_DAILY_LIMIT` defaults to 100 requests per UTC day across the service. The counter persists in SQLite. After a provider error, timeout, or exhausted limit, Genie uses the local parser.

Once the owner configures a provider and approves a run, `npm run eval -- --model` exercises the same organizer cases with the planner enabled. Configure the two USD-per-million rates from the provider for a cost estimate. [How the planner and checkout interact](ARCHITECTURE.md#how-genie-decides-when-to-ask-or-act)

## Operations and release status

- **Local health.** `GET /api/health` checks SQLite and reports catalogue counts. Expect 120 restaurants and 3,000 dishes after setup.
- **Backups.** A file-backed database gets a consistent SQLite snapshot once per UTC day. The `backups/` directory beside the database keeps seven copies. To restore, stop Twiggy, archive the current database and any `-wal` and `-shm` sidecars, copy the chosen snapshot to `DB_PATH`, restart, and verify health plus a known test account and order.
- **Release.** GitHub Actions tests changes to `main` before triggering Render. A separate workflow pings the HTTPS health route every five minutes during its runs. The Render free service uses ephemeral storage. For a deployment where data must survive restarts, configure a persistent volume for `DB_PATH`. [Deploy workflow](.github/workflows/deploy.yml) · [Keep-awake workflow](.github/workflows/keep-awake.yml)
- **Simulation scope.** Cart totals are listed dish prices. Fulfillment, fees, payments and refunds are outside the demo. Catalogue tags cannot verify trace exposure from a kitchen.

## AI usage log

Pending owner entry.
