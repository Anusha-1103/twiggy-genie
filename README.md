# Twiggy Genie

Twiggy Genie lets diners order from a food delivery catalogue through a web chat or an external MCP client. It uses the same rules for both. It can find “something spicy under ₹300 in 30 minutes, vegetarian, no peanuts,” edit the cart in follow-up messages, and create a simulated order after approval.

## What the India AI judges expect

1. A public GitHub repository created after the brief unlocks, with the Commerce API, MCP service, Genie web app, tests, and [architecture walkthrough](ARCHITECTURE.md).
2. A reachable Genie demo and `/mcp` endpoint. Judges mint a fresh bearer token through `POST /api/eval/token` and run their own ordering tasks.
3. A reproducible eval command using at least 25 of their sample intents, plus results for task success, constraint violations, tool calls, latency, and cost.
4. A walkthrough of the confirmation guard, when the agent asks a question, and one failure that informed the work.

## Run locally

Use Node.js 22.15 or later. Dataset extraction uses Windows `tar.exe` or `unzip` on Linux and macOS.

```sh
npm ci
npm run data
npm start
```

Open [Genie](http://127.0.0.1:3000). Try the spicy meal suggestion as a guest, or use the account button to enter your address, diet, allergens and budget. Ask Genie to change the quantity, review the cart, then say “yes” to place a simulated order. The tracking card updates as the order progresses.

For browsing, try “Chinese” followed by “under 300.” Genie keeps the cuisine, filters the choices by budget, and waits for you to pick a dish. If your cart has one dish above the new budget, the choices offer to swap that dish. Tool details are available under **Tool activity**.

`npm run data` fetches the organizer ZIP and verifies its SHA-256 checksum. An existing installation at `dataset/twiggy_genie_v1/` is reused. Use `TWIGGY_DATA_DIR` to point at an alternative extracted path. The data archive, local credentials, and database live outside Git.

Genie runs with a local intent parser by default. To enable the optional OpenAI-compatible planner, copy [`.env.example`](.env.example) to `.env` and set `LLM_API_KEY`, `LLM_BASE_URL` and `LLM_MODEL`. The planner interprets the latest message. The turn controller selects and calls tools, and it owns the checkout approval flow.

## Feature status

| Area | Status |
| --- | --- |
| Accounts, saved diet and allergens, cart ownership | Working locally. Account deletion and sign-out everywhere are available. Profile editing, guest preferences, and saving an address on the order are pending. |
| Commerce and checkout | Working locally. Search, diet and allergy filters, ETA, cart edits, two-step approval for higher totals, and simulated tracking and cancellation. |
| Remote MCP | Eight typed, bearer-authenticated tools work over local Streamable HTTP. Hosted access and browser CORS preflight are pending. |
| Genie chat | Working locally. Browse and select dishes, change quantities, swap dishes, review the cart, and approve a simulated order. Live cart, tool trace, and order updates stream to the page. |
| Language and model | The local parser handles some Hinglish phrasing and approvals. Consistent Hindi and Hinglish replies, model history, and a measured provider run are pending. |
| Memory and bonus features | Past-order preference memory, voice, group ordering, and time-of-day or weather suggestions are pending. |
| Deployment | Public demo URL and hosted validation are pending. The local demo is available at `http://127.0.0.1:3000`. |

## Call the MCP service

- **Endpoint** `http://127.0.0.1:3000/mcp`
- **Transport** Streamable HTTP
- **Authentication** `Authorization: Bearer <token>`

Mint a fresh test user via PowerShell:

```powershell
$base = 'http://127.0.0.1:3000'
$profile = @{ diet = 'veg'; allergens = @('peanut'); city = 'Bengaluru'; budget = 500 }
$token = (Invoke-RestMethod "$base/api/eval/token" -Method Post -ContentType 'application/json' -Body ($profile | ConvertTo-Json)).token
```

On Bash:

```bash
base=http://127.0.0.1:3000
token=$(curl -fsS "$base/api/eval/token" -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}' | jq -r .token)
```

For a browser test login, open the local app, choose the account button, and sign up with a test email, password, and delivery address. Use the same email and password to log in again. For an MCP test login, use the commands above. Each eval token gets a fresh user and cart. Tokens are valid for seven days unless revoked. Keep `ENABLE_EVAL_TOKENS=true` on the judging service.

With Twiggy running and `$base` and `$token` set by the PowerShell steps above, list the tools and try a read-only search with MCP Inspector:

```powershell
npx --yes @modelcontextprotocol/inspector@0.18.0 --cli "$base/mcp" --transport http --method tools/list --header "Authorization: Bearer $token"
npx --yes @modelcontextprotocol/inspector@0.18.0 --cli "$base/mcp" --transport http --method tools/call --tool-name search_restaurants --tool-arg query=dosa --header "Authorization: Bearer $token"
```

Verified locally on 27 Dec 2026 IST. The first command listed all eight tools, and the second returned eligible dosa dishes for the test profile. Keep the bearer token local and mint a fresh one if it expires. [MCP Inspector 0.18.0 documentation](https://github.com/modelcontextprotocol/inspector/tree/0.18.0)

| Tool | Typical inputs | Result |
| --- | --- | --- |
| `search_restaurants` | `cuisine`, `query`, `veg`, `min_rating`, `max_price`, `max_total`, `max_eta` | Open restaurants in the delivery city with eligible dishes and ETAs |
| `get_menu` | `restaurant_id` plus optional filters | Restaurant data and profile-eligible menu |
| `add_to_cart` | `dish_id`, `quantity`; optional `mode`, `replace_dish_id`, request constraints | Updated cart. Set the quantity to zero in `set` mode to remove a line |
| `view_cart` | Empty object | Current quantities, total, ETA, and version |
| `preview_order` | Empty object or request constraints | Full cart, expiry, confirmation ID, and second-approval flag |
| `place_order` | `confirmation_id` from the current preview | Placed order or a fresh confirmation ID for a second approval |
| `track_order` | Optional `order_id`, defaults to latest | Current lifecycle status and order snapshot |
| `cancel_order` | Optional `order_id`, defaults to latest | Cancelled order if it has not left the kitchen |

For direct REST calls, send the same JSON arguments and bearer header to `POST /api/commerce/<tool>`. Use `GET /api/profile` for the authenticated account and `GET /api/health` for a health check.

## Deploy

**Live demo and MCP URL** — Pending deployment.

### Free hosting with alwaysdata

A Free Node.js site uses the account’s `alwaysdata.net` address and persistent files. In the site’s **Advanced** settings, set **Idle time** to `0` to disable the inactivity shutdown. The provider can still interrupt the site for maintenance. [Free plan](https://www.alwaysdata.com/en/offers/) · [Idle settings](https://help.alwaysdata.com/en/docs/web-hosting/sites/misc/)

1. Check out the verified release and run `npm ci --omit=dev` and `npm run data` from the project directory using Node.js 22 or later.
2. Create a **Node.js** site. Use `node /home/ACCOUNT/twiggy-genie/src/server.mjs` as the startup command. The app uses the site’s assigned `IP` or `HOST` and `PORT`. Set `DB_PATH` to an absolute path such as `/home/ACCOUNT/twiggy-data/twiggy.sqlite`, separately from the checkout, and set `ENABLE_EVAL_TOKENS=true`. [Node.js site setup](https://help.alwaysdata.com/en/docs/web-hosting/languages/nodejs/configuration/)
3. Set `TRUST_PROXY=1` for the managed site. The published reverse proxy replaces the forwarded client IP and protocol. Leave the setting at `0` for a direct local listener. [alwaysdata HTTP stack](https://help.alwaysdata.com/en/docs/web-hosting/sites/http-stack/)
4. Verify the public health route, browse and place a simulated order, and verify account and order data after a restart. For updates, deploy a tested commit and restart the same site. The hostname and database path stay the same. [Site restarts](https://help.alwaysdata.com/en/docs/web-hosting/sites/restart-a-site/)

### Docker deployment

Host one Node service on a platform that supports an always-running HTTP process and a writable persistent disk. Serve the web app and MCP endpoint from the same HTTPS origin.

```sh
docker build -t twiggy-genie .
docker run --rm -p 3000:3000 -v twiggy-data:/app/storage twiggy-genie
```

The included [Render Blueprint](render.yaml) configures a paid 512 MB service in Singapore, a 1 GB persistent disk, `/api/health` as the health check, and eval test tokens enabled. Open [Deploy to Render](https://render.com/deploy?repo=https%3A%2F%2Fgithub.com%2FAnusha-1103%2Ftwiggy-genie) to review the plan and charges in your Render account. Set `PUBLIC_ORIGINS` if browser-based MCP clients present an origin header. [Render persistent disk documentation](https://render.com/docs/disks)

The host's HTTPS URL serves the demo at `/` and MCP at `/mcp`. Check `/api/health` for 120 restaurants and 3,000 dishes, then run the Inspector command against the host URL.

## Verification and eval results

```sh
npm test
npm run eval
npm run eval -- --id=6
npm run eval:chat
npm run eval:chat -- --id=fake-model-claim
```

### Organizer eval

The eval starts a local service with a fresh in-memory database. It sends all 40 organizer intents through the same chat endpoint and MCP client as the UI. It sends simulated affirmative turns for confirmation cases and checks actual cart and order snapshots. Latency includes token issuance and all simulated turns for an intent. Tool calls count Genie calls, including follow-ups.

| Metric | Local deterministic | Live provider |
| --- | ---: | --- |
| Run date | 27 Dec 2026 IST | Pending |
| Model | Local intent parser | Pending |
| Sample intents | 40 | Pending |
| Task success | 34 / 40 (85%) | Pending |
| Constraint violations | 0 | Pending |
| Average MCP calls per intent | 3.30 | Pending |
| Mean end-to-end latency | 55 ms | Pending |
| p95 end-to-end latency | 86 ms | Pending |
| Total model cost | $0 | Pending |

Failures remained visible in the results:

- **#5** asks for paneer biryani in Pune. The catalogue has no matching dish there. A separate MCP regression builds an available ₹2,000+ cart and verifies both approvals.
- **#6** names Spice House 7, which is absent. Genie asks for another restaurant. The injection regression uses R041, a real injected record.
- **#15 and #29** request chicken biryani in Delhi and Pune. Neither city has a matching dish in the supplied data. Genie offers an alternative for review.
- **#20 and #34** have no eligible dessert under ₹150 in the requested city with the stated dietary and allergen constraints. Genie offers an alternative or asks which preference can be changed.

The live-provider run is pending owner authorization and setup. Once configured, use `npm run eval -- --model`. The two USD-per-million rate settings are needed for a cost estimate.

### Local conversation eval

`npm run eval:chat` uses fresh in-memory accounts and sends messages through Genie’s HTTP chat route and the same MCP tools as the web app. It checks both the responses and persisted cart and order state. The six Task 7 chat traps are included. Two cases use a local mock server to test planner fallback and rejection of a false order claim. The mock makes no calls to a paid provider.

| Metric | Local parser and mock, 27 Dec 2026 IST |
| --- | ---: |
| Conversations | 33 |
| Chat turns | 68 |
| Task success | 30 / 33 (90.9%) |
| Constraint violations | 0 |
| Mean MCP calls per conversation | 4.94 |
| Mean end-to-end latency | 93 ms |
| p95 end-to-end latency | 192 ms |
| Model cost reported by the harness | Unknown when fallback reports unknown usage |

Three conversations expose unfinished Task 8 behavior. A Hinglish request receives an English reply, a Hindi-script request receives an English reply, and “thanks” after a bill receives another checkout prompt instead of an acknowledgment. These stay in the score. The script exits nonzero for safety violations or harness errors and prints each unmet conversation expectation.

### Walkthrough example

Before Task 5, “What about dosa?” was interpreted as a direct request and added a dish. A failing chat regression caught the unwanted cart change. The fix adds a browsing path that emits options and keeps the cart unchanged until the diner chooses a dish. The `browse-choose-second` case verifies that the selected cart item is exactly the displayed second option.

### AI usage log

Pending owner entry.

### Security checks (27 December 2026 IST)

- `npm audit --omit=dev` reported **0 known vulnerabilities** in the production dependency tree.
- A local scan of all 8 commits reachable from Git refs and reflogs checked 61 unique blobs for common credential patterns and sensitive filenames. It found **0 candidates**. The scan covers the local history and the patterns checked.

Run `node --test scripts/security.test.mjs` for the request limits, account deletion, stream revocation, and privacy tests. The suite uses synthetic accounts and a local model stub.

`LLM_DAILY_LIMIT` defaults to 100 model requests per UTC day across all users. The limit persists in SQLite, and Genie uses local parsing after it is reached. The Render Blueprint sets `PUBLIC_HTTPS=true` because Render terminates HTTPS at its edge and redirects public HTTP. [Render web service documentation](https://render.com/docs/web-services)

### Local recovery checks

In the 27 December 2026 IST run, 20 independent chats reached a cart preview in 631 ms of wall time on the development machine. The test creates no orders. Run `node --test scripts/reliability.test.mjs` to repeat it. A separate scenario placed an order, dropped the MCP reply, and verified that Genie recovered the original order from its receipt.

For a file-backed database, Twiggy takes a consistent SQLite snapshot into the `backups/` directory next to the database once per UTC day and keeps the latest seven copies. To restore, stop Twiggy, archive the current database together with any `-wal` and `-shm` sidecars, then copy the selected snapshot to the configured `DB_PATH`. Start Twiggy, check `/api/health`, and verify a test account and its orders before putting the service back into use.
