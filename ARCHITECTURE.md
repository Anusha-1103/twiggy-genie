# Twiggy Genie architecture

## The problem in plain language

Twiggy wants the same ordering experience inside its own chat and inside an external AI assistant. A diner can describe a meal, give a spending or delivery limit, and change their mind in the next message. The software needs to identify valid dishes, show the exact cart and total, and wait for acceptance before creating an order. Model interpretation helps with language. The commerce service has the final say on which operations are allowed.

## How the pieces fit

```mermaid
flowchart LR
    Diner --> Web["Genie web chat"]
    Web -->|message and session| Genie["Genie turn controller"]
    Genie -->|optional user-message parsing| Planner["LLM planner"]
    Genie -->|SDK client and bearer| MCP["Twiggy /mcp"]
    External["External MCP client"] -->|Streamable HTTP and bearer| MCP
    MCP --> Commerce["Commerce service"]
    Rest["Authenticated REST API"] --> Commerce
    Commerce --> Catalog["Organizer JSON catalogue"]
    Commerce --> DB[("SQLite users, sessions, carts, previews and orders")]
    Genie -->|SSE messages, trace and cart| Web
    Commerce -->|SSE status changes via HTTP API| Web
```

| Component | Implementation | Responsibility |
| --- | --- | --- |
| Data and filtering | `src/catalog.mjs`, `scripts/fetch-data.mjs` | Load 120 restaurants and 3,000 dishes with original IDs. Keep only structured restaurant fields. Apply diet and allergen rules and calculate a distance-based ETA. |
| Auth and storage | `src/store.mjs` | Store salted scrypt password hashes and hashes of opaque bearer tokens. Give every signup and eval profile a separate user ID. Persist carts, order snapshots, and checkout approvals in SQLite. |
| Commerce | `src/commerce.mjs` | Search, menu browsing, cart edits, previews, checkout, tracking and cancellation. Use the authenticated user ID in every private read and mutation. |
| MCP | `src/mcp.mjs`, `src/schemas.mjs` | Serve eight tools with typed inputs and outputs. Authenticate every Streamable HTTP request. Adapt tool calls to the same service used by the REST routes. |
| Genie | `src/intent.mjs`, `src/genie.mjs` | Parse each turn using a local parser or an optional LLM planner. Call the remote endpoint through the official SDK. Maintain cart edit context and explicit approval state. |
| Web | `public/`, `src/server.mjs` | Provide signup and login, chat, tool trace, cart and status updates. Render catalogue and chat text as plain text. Stream events to the browser over HTTP. |
| Verification | `scripts/eval.mjs`, `scripts/commerce.test.mjs` | Run organizer intents through the chat and MCP flow, and probe guards directly over MCP. |

## A complete order

1. Genie extracts dish, cuisine, quantity, budget, spice, and ETA constraints. It takes the profile diet and allergens from the authenticated account.
2. With a concrete request, Genie uses `search_restaurants` to find eligible dishes. For an underspecified request such as “something nice,” it asks one question. If a requested item has no safe match, it can offer a safe alternative and wait for the diner to accept that option.
3. `add_to_cart` checks the entire proposed cart. Quantity edits and replacements use that same tool. The mutation increments the cart version and invalidates its previous approval.
4. `preview_order` validates the exact items again and returns the total, ETA, and an opaque two-minute confirmation ID. Genie displays the preview to the diner.
5. Genie accepts a separate affirmative chat turn. The model planner has zero checkout actions. The commerce service independently validates the token’s user, version, expiry, and stage. Order creation, cart clearing, and confirmation consumption happen in one transaction.
6. A total over ₹2,000 consumes the first confirmation and produces a second ID without creating an order. Genie displays the total again and requires another affirmative turn. The external MCP client is responsible for getting affirmative consent between its calls. The server can prove possession of a valid token and compliance with the checkout sequence.
7. The order transitions through PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY and DELIVERED at elapsed times of 0, 5, 12, 25 and 45 seconds. Tracking computes status from the persisted placement time, so it can recover after a restart. Cancellation is available before dispatch.

## Decisions and assumptions for the demo

- **ETA.** Prep time plus 5 minutes of dispatch time and 2.4 minutes per straight-line kilometer, rounded up. If the user shares coordinates, those are used with the delivery address. Otherwise the selected city center is used. Multi-item ETA uses the slowest line. Road routing and text-address geocoding are outside this simulator.
- **Availability and totals.** The supplied `is_open` flag controls availability. A cart total is the sum of the listed dish prices and quantities. The simulator does not collect payment or delivery fees.
- **Budget.** The profile budget applies by default. A request can explicitly set a different total limit. One exception is a user-requested large quantity totaling more than ₹2,000. It can be staged for review and always requires two approvals. A hard limit explicitly supplied for the cart still applies.
- **Allergens.** Labels apply to the supplied ingredient data. Unknown allergen names with no matching catalogue tag cause dish filtering to fail closed. The simulator has no kitchen cross-contact data.
- **Untrusted text.** Descriptions are excluded at ingestion. The planner receives the current user message and a flag indicating whether a cart exists. Catalogue copy, account details, preview tokens, and tool results stay outside its prompt.
- **Persistence.** SQLite suits a single service instance with a persistent disk. The catalogue is fetched during setup and loaded at startup. In-progress Genie approval prompts and edit context are held in process memory. After restart the user can request a fresh preview from the persisted cart.

## Walkthrough talking points

- **Why confirmation lives in code.** A model prompt can be ignored. For a stale, expired, replayed, or other-user token, the transaction fails without forming an order. Show this with the confirmation regression in `npm test`.
- **Ask or act.** Vague food requests get a single clarifying question. A concrete request can stage a safe cart. The action threshold for an order is a distinct approval for the exact current preview. The higher amount requires a second approval.
- **Eval failure and change.** Intent #6 names a restaurant absent from the archive. Genie asks for another restaurant. The eval keeps that case as a failure and a separate regression uses the actual injected `R041` description to exercise catalogue handling. A multi-turn regression also caught “swap it” treating “it” as a dish name. The parser now resolves that pronoun to the single cart line and asks for a dish when there are multiple lines.
