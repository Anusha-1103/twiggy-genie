# Twiggy Genie architecture

The India AI brief asks for one food ordering platform with two entry points. A diner can shop in Genie or use an assistant that supports MCP. Both paths need to find the same eligible dishes and obey the same checkout rules. The project delivers a commerce service, eight typed MCP tools, and a streaming web client with an agent that calls those tools.

[Run the demo and see the measured results](README.md)

## System overview

```mermaid
flowchart LR
    D["Diner"] --> W["Genie web app"]
    X["External MCP client"] -->|"Streamable HTTP + bearer"| M

    subgraph S["One Node.js service"]
        G["Genie turn controller"]
        M["MCP endpoint"]
        R["Authenticated REST routes"]
        C["Commerce rules"]
        G -->|"Official MCP client + user's bearer"| M
        M --> C
        R --> C
    end

    W -->|"Chat via HTTP"| G
    G -->|"SSE replies, choices and trace"| W
    W -->|"Profile, cart controls and tracking"| R
    G -.->|"Optional structured intent request"| P["Model provider"]
    C --> J["Organizer catalogue loaded into memory"]
    C --> DB[("SQLite")]
```

Genie makes its tool requests over HTTP through the official MCP client, even when the endpoint lives in the same Node process. A shopper using an external assistant and a shopper using Genie therefore hit the same authentication, schemas and commerce rules. The browser uses REST for direct profile and cart controls. These routes call the same commerce functions.

| Layer | Responsibility | Code |
| --- | --- | --- |
| Catalogue | Fetch the archive, verify its checksum, project structured fields, and compute candidate eligibility and ETA. | [Fetch script](scripts/fetch-data.mjs), [catalogue](src/catalog.mjs) |
| Commerce | Own the final decision on cart admission, bills, checkout, tracking and cancellation. | [Commerce](src/commerce.mjs) |
| Transport | Bind the bearer to a user, validate REST and MCP messages, and stream browser events. | [Server](src/server.mjs), [MCP](src/mcp.mjs), [schemas](src/schemas.mjs) |
| Agent | Interpret turns, carry forward context, choose tools and generate a grounded response. | [Controller](src/genie.mjs), [intent planner](src/intent.mjs), [reply templates](src/replies.mjs) |
| Web | Render a session’s messages, choices, cart and order cards and collect profile edits, written input and optional voice drafts. | [HTML](public/index.html), [browser logic](public/app.js), [voice](public/voice.js) |
| Storage | Persist account, cart, session and order state, including confirmation and replay recovery. | [SQLite store](src/store.mjs) |
| Verification | Test the transport, commerce rules and multi-turn behavior. | [Organizer eval](scripts/eval.mjs), [conversation eval](scripts/chat-eval.mjs) |

## How Genie decides when to ask or act

| Diner input | What Genie does | What happens to the cart |
| --- | --- | --- |
| “Something nice” | Ask a single question and offer up to three example requests based on India Standard Time. | Unchanged |
| “Chinese,” then “under 300” | Keep the cuisine from the previous turn and browse under the tighter limit. | Unchanged until a choice |
| “The second one” | Resolve the index against the shown choices and check their cart version. | Add or swap exactly that item if valid |
| “Order one vegetarian dish under ₹180” | Search under the applicable limits, pick an eligible dish, then add and preview. | Updated and awaiting approval |
| “Make it two” or “less spicy” | Use the current line and retained constraints. Check quantity or replacement before showing a new bill. | Updated only if the operation is allowed |
| “Yes, but make it two” | Read the edit as the action, then require approval of the resulting bill. | Updated if valid, with a fresh preview |
| “I’m allergic to peanuts” | Record the restriction, invalidate the old approval and filter future choices. An unlisted allergen pauses checkout until acknowledged and remains visible on later bills. | Acknowledgement never places an order. Known restrictions still apply. |
| “My usual” | Count dishes across the user’s latest 20 non-cancelled orders, break ties by recency, and optionally limit to a named restaurant. | Normal safe add and preview |
| “Is it spicy?” or “Thanks” | Use known facts for a food question or acknowledge small talk. | Existing bill and cart remain valid |

### Optional model and content boundaries

The local parser checks approval words, request restrictions and recognized actions. The optional planner receives a projection of the current message, up to four preceding user messages, current dish names, quantities and prices, and options already shown. Genie redacts known account details and ID-like strings. Restaurant descriptions, session tokens, and confirmation IDs stay outside planner context. A Zod schema validates the planner result. The merge retains explicit browsing and stricter constraints, and limits how the model can interpret budgets by requiring a number in the user’s words.

The service applies a 12-second provider timeout and a persisted request ceiling. On an unavailable or invalid model response, the local parser handles the turn. The turn controller chooses which tools to call. A model-suggested question must match an approved clarification type, which Genie renders in the user’s language. Replies draw factual details from structured tool results. The browser renders reply text, menu names and address text as plain text. Optional browser dictation fills the composer draft, so even a recognized “yes” requires the user to send it.

## Checkout and consent

```mermaid
sequenceDiagram
    actor D as Diner
    participant G as Genie or MCP client
    participant C as Commerce
    participant DB as SQLite

    D->>G: Request a dish or choose an option
    G->>C: add_to_cart
    C->>DB: Validate, increment cart version and clear old approval
    G->>C: preview_order
    C->>DB: Save stage 1 hash for user and cart version
    C-->>G: Bill, expiry and stage 1 confirmation ID
    G-->>D: Exact items, quantities, total and ETA
    D->>G: Explicit yes in a separate turn
    G->>C: place_order with stage 1 ID
    alt Total above default budget or above ₹2,000
        C->>DB: Replace stage 1 with stage 2 ID hash
        C-->>G: RECONFIRMATION_REQUIRED
        G-->>D: Show total again and ask for a second yes
        D->>G: Explicit second yes
        G->>C: place_order with stage 2 ID
    end
    C->>DB: Write order and receipt, clear cart and approval atomically
    alt Normal response
        C-->>G: Order ID and status
    else Placement reply interrupted in Genie
        G->>DB: Look up own order by confirmation hash through commerce
        DB-->>G: Original order if already committed
    end
    G-->>D: Report placement and show tracking
```

**The invariant.** To create an order, the opaque confirmation ID must be valid for this user, the current cart version, the current stage, and its two-minute expiry. Preview and checkout each run commerce validation. A new preview replaces the previous ID, and a cart or profile edit invalidates it. The receipt hash on the order lets Genie recover a committed placement if its response was lost. Checkout and confirmation consumption are transactional, so a retry cannot place the same cart twice.

For an external assistant, the server can verify this protocol and the exact preview attached to the ID. The external client is responsible for obtaining the user’s affirmative consent before each `place_order` call.

### Validation rules

- **Diet and allergens.** Commerce enforces the saved profile and chat diet. Genie uses a food description such as “veg biryani” for that search. Known allergens remain additive. Unlisted allergens declared in chat pause discovery and checkout until the diner acknowledges the gap. Acknowledgement invalidates any old bill and leaves a warning on future bills. Unknown allergens on a saved profile still block matching dishes. Labels cannot verify cross-contact in a restaurant.
- **Budget.** The profile budget supplies the default cart limit. A request can set a different hard limit. An explicit large order can enter review under the large-order path. The higher-cost branch still requires two approvals when the total exceeds the default budget or ₹2,000.
- **ETA.** Per dish, use the listed prep time plus five minutes for dispatch and the ceiling of 2.4 minutes per straight-line kilometre. The delivery point comes from shared coordinates or the selected city’s center. A multi-item cart uses its slowest line. The selected address is preserved on the confirmed order.
- **Availability.** Discovery and checkout use the catalogue's opening flags. A closed restaurant cannot fulfil an order. Neither the model nor description text can override these flags.
- **Isolation.** Authentication scopes every private database read and write to a user. Profile changes, carts, order history and tracking all use that identity. The server stores hashes of random bearer tokens and salted scrypt password hashes.

## Order lifecycle and tracking

```mermaid
stateDiagram-v2
    [*] --> PLACED
    PLACED --> ACCEPTED: 5 seconds from placement
    ACCEPTED --> PREPARING: 12 seconds
    PREPARING --> OUT_FOR_DELIVERY: 25 seconds
    OUT_FOR_DELIVERY --> DELIVERED: 45 seconds
    PLACED --> CANCELLED: Cancel
    ACCEPTED --> CANCELLED: Cancel
    PREPARING --> CANCELLED: Cancel
    DELIVERED --> [*]
    CANCELLED --> [*]
```

The simulator calculates the lifecycle from the saved order timestamp and cancellation flag. It can recover the same order after a restart without an in-memory job queue. Browser tracking uses an authenticated SSE stream with 15-second heartbeats. A page reload retrieves the latest active order and opens a new stream. The browser keeps up to 40 completed conversation turns in tab session storage. Approval buttons and tool credentials are excluded from the transcript. **New chat** resets the conversation. Sign-out clears it.

## Data model

```mermaid
erDiagram
    USERS ||--o{ SESSIONS : owns
    USERS ||--o| CHAT_RULES : has
    USERS ||--o| CONFIRMATIONS : has
    USERS ||--o{ ORDERS : places
```

| Table | Fields | Use |
| --- | --- | --- |
| `users` | `id` PK, `email` unique nullable, `password`, `profile`, `cart`, `temporary_expires` | Owns one profile and cart. The cart JSON holds dish IDs and quantities, constraints, and a version. Temporary profiles omit registered credentials. |
| `sessions` | `token_hash` PK, `user_id` FK, `expires` | Authenticates browser sessions and eval bearers. A registered account can have multiple sessions. |
| `chat_rules` | `user_id` PK and FK, `rules` | Persists structured chat disclosures per user. New chat clears chat rules. Profile rules are independent. |
| `confirmations` | `token_hash` PK, `user_id` unique FK, `version`, `expires`, `stage` | Stores only the active approval for a user’s cart. |
| `orders` | `id` PK, `user_id` FK, `created`, `cancelled`, `snapshot`, `confirmation_hash` unique when present | Stores an immutable snapshot of items, bill, ETA and address, plus cancellation state and the receipt used for placement recovery. |
| `login_attempts` | `id` PK, `email_hash`, `attempted` | Rolling throttle for login attempts across source IPs. |
| `daily_model_usage` | `day` PK, `calls` | Accounts for planner requests across users for each UTC day. |

Catalogue files are read at startup and retain their source IDs. Descriptions are excluded from the application’s catalogue projection because those fields can contain prompt injections. Other per-turn context such as offered choices, last filters, and pending approval controls lives in process memory. After a restart the cart remains, and a new bill gives Genie fresh checkout context.

## Reliability and operating limits

| Concern | Design |
| --- | --- |
| Concurrency | One in-flight chat per user. Commerce groups cart and checkout writes in SQLite transactions. The order receipt has a unique index. |
| Transport failure | Genie uses the user-bound receipt to recover a placement when MCP did not return its response. A new page can reconnect to an active order. |
| Restart and backups | A running shutdown handler closes streams and the database under a bounded deadline. Daily SQLite snapshots on a persistent disk retain seven copies. [Restore steps](README.md#operations-and-release-status) |
| Monitoring | Health queries SQLite and reports catalogue counts. JSON request logs include ID, route, status and duration, with tool names, model and token counts for chat. |
| Deployment shape | The live demo uses a single Render Free service with HTTPS and ephemeral storage. A restart erases accounts, carts and orders. The same code supports a persistent `DB_PATH` volume in other deployments. |

The simulator uses straight-line distance, static opening flags and accelerated fulfillment. There is no restaurant handoff, payment integration or verified cross-contact data. SQLite persistence and in-process turn state suit the single-instance demo.

## Walkthrough questions

**Why does the confirmation ID live in code?**
Commerce can check it against the actual user, cart version, expiry and approval stage. A text instruction to wait cannot make those checks authoritative. A stale, expired, or borrowed ID fails before an order is written.

**When does Genie ask a question?**
It asks when the dish or other required information is unclear. Browsing offers choices. A specific request lets Genie safely stage a cart. Placing an order always requires approval of the bill, with another approval for a total above the thresholds.

**What failed and how did you fix it?**
“What about dosa?” used to add an item when the diner only wanted to compare. The controller now returns selectable results for browsing wording. A regression checks the empty cart before selection, then checks that “the second one” previews that exact dish. That conversation now passes the local suite.
