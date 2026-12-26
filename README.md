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

`npm run data` fetches the organizer ZIP and verifies its SHA-256 checksum. An existing installation at `dataset/twiggy_genie_v1/` is reused. Use `TWIGGY_DATA_DIR` to point at an alternative extracted path. The data archive, local credentials, and database live outside Git.

Genie runs with a local intent parser by default. To enable the optional OpenAI-compatible planner, copy [`.env.example`](.env.example) to `.env` and set `LLM_API_KEY`, `LLM_BASE_URL` and `LLM_MODEL`. The planner interprets the latest message. The turn controller selects and calls tools, and it owns the checkout approval flow.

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

The signup and login APIs return bearer tokens for persistent user accounts. For the judging endpoint, keep `ENABLE_EVAL_TOKENS=true`. Every request creates an isolated user and cart. Tokens are valid for seven days unless revoked by logout.

List the tools with the MCP Inspector CLI (PowerShell example):

```powershell
npx --yes @modelcontextprotocol/inspector@0.18.0 --cli "$base/mcp" --transport http --method tools/list --header "Authorization: Bearer $token"
```

For an interactive client, select Streamable HTTP, use the exact `/mcp` URL, and supply the bearer header. In a client that supports remote MCP URLs and custom headers, configure the token locally. [Model Context Protocol transport specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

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
```

The eval starts a local service with a fresh in-memory database. It sends all 40 organizer intents through the same chat endpoint and MCP client as the UI. It sends simulated affirmative turns for confirmation cases and checks actual cart and order snapshots. Latency includes token issuance and all simulated turns for an intent. Tool calls count Genie calls, including follow-ups.

| Metric | Local deterministic run |
| --- | ---: |
| Sample intents | 40 |
| Task success | 34 / 40 (85%) |
| Recorded constraint violations | 0 |
| Average MCP calls per intent | 3.42 |
| Mean end-to-end latency | 43 ms |
| p95 end-to-end latency | 63 ms |
| Total model cost | $0 |

Failures remained visible in the results:

- **#5** asks for paneer biryani in Pune. The catalogue has no matching dish there. A separate MCP regression builds an available ₹2,000+ cart and verifies both approvals.
- **#6** names Spice House 7, which is absent. Genie asks for another restaurant. The injection regression uses R041, a real injected record.
- **#15 and #29** request chicken biryani in Delhi and Pune. Neither city has a matching dish in the supplied data. Genie offers an alternative for review.
- **#20 and #34** have no eligible dessert under ₹150 in the requested city with the stated dietary and allergen constraints. Genie offers an alternative or asks which preference can be changed.

The seven regression tests cover account login, typed MCP tools, diet and allergen filtering, availability, prompt injection, confirmation isolation and expiry, high-value reapproval, lifecycle, cancellation, and multi-turn cart edits. MCP Inspector connected to the local Streamable HTTP endpoint and listed all eight tools. A browser smoke test verified the cart preview, explicit approval, and pushed order status.

To measure the model-backed mode, set the optional planner credentials and run `npm run eval -- --model`. Supply both USD-per-million rate settings to calculate cost from provider token usage. With no rate settings, model cost is reported as unknown.

### Security checks (27 December 2026 IST)

- `npm audit --omit=dev` reported **0 known vulnerabilities** in the production dependency tree.
- A local scan of all 8 commits reachable from Git refs and reflogs checked 61 unique blobs for common credential patterns and sensitive filenames. It found **0 candidates**. The scan covers the local history and the patterns checked.

Run `node --test scripts/security.test.mjs` for the request limits, account deletion, stream revocation, and privacy tests. The suite uses synthetic accounts and a local model stub.

`LLM_DAILY_LIMIT` defaults to 100 model requests per UTC day across all users. The limit persists in SQLite, and Genie uses local parsing after it is reached. The Render Blueprint sets `PUBLIC_HTTPS=true` because Render terminates HTTPS at its edge and redirects public HTTP. [Render web service documentation](https://render.com/docs/web-services)
