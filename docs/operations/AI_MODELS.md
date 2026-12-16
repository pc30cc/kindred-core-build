# AI models: failover, failure classes and billing of attempts

Owner's request (2026-12-16): when a model does not answer, the next model
answers automatically, on both WebYar and RESPOK; the customer pays the price
of the model that was actually used. It started with the 2026-12-16 incident:
OpenAI retired `gpt-5-nano`, the platform default on both brands, and every AI
reply failed. The design is `docs/design/2026-12-16-ai-models.md` (branch
`claude/optimistic-euler-kej3u2`); this page is the runbook of what is built.

This page covers **PR 1, the failover engine** (no migration) and **PR 2, the
Super Admin catalog** (migration 307: providers with encrypted keys, the model
catalog and its prices, the routing chain, persisted health; see "Super Admin
runbook" below), and **PR 4, prices follow the model** (no migration; see
"Prices follow the model" below). The workspace model choice (PR 3) extends
this page.

## How a call runs

```text
caller (engine turn, Say-now, operator assist, playground, KB worker, …)
  └─ executeAICompletion / executeAICompletionWithConfig      server/services/ai/index.ts
       └─ withAiIdempotency(requestId)        one logical request = one loop
            └─ runOneCompletion               one billing Run (the caller's or a standalone one)
                 ├─ route = resolveAIRoute()                  server/services/ai/routing.ts
                 ├─ orderByHealth(route)                      server/services/ai/health.ts
                 └─ for each entry, until one answers:
                      price check (ENFORCED) → budget top-up (fallbacks)
                      → runtimeComplete(entry, {timeoutMs})   one AI Runtime call
                      → classify the failure                  shared/ai/failover.ts
                      → fail over, or stop
```

- **Core decides, the AI Runtime executes.** The runtime stays stateless and
  makes one attempt per call (plus its own same-model retries on 408/429/5xx
  inside its 28 s budget). It never chooses a model.
- **One loop per logical request.** A replay of the same `requestId` returns the
  first loop's outcome; nothing is called or logged twice.
- **One `ai_usage_logs` row per logical call**: on success with the provider
  and model that answered, on failure with the last error. When more than one
  attempt was made (or an entry was skipped), `metadata.attempts` lists them:
  `[{provider, model, class, status?, ms}]` (`class` is `ok` for the answer),
  and `metadata.skipped_by_health` lists entries the health memory skipped.
  `ai_requests_count` therefore still counts a visitor message once.

## The route

`resolveAIRoute(cfg, workspaceId, needs)` returns `{entries, source}` (plus,
for the platform chain, `failover` and per-entry `capabilities`):

1. **Workspace BYOK** (`source: 'workspace_byok'`): an active
   `provider_configs` row of type `ai` with an `api_key` is used **alone**. A
   platform fallback behind it would change who pays the provider.
2. **Workspace choice** (`source: 'workspace_choice'`, migration 308, plan
   key `ai_model_choice`): the workspace's saved model at the head, then the
   platform chain without it, when the plan allows it and the model is on
   offer, healthy and fits the call; otherwise ignored (and kept). See
   "Workspace model choice" below.
3. **Platform chain** (`source: 'platform_chain'`, migration 307):
   `app_runtime_config.ai_model_routing` over the catalog, through a
   per-process snapshot (`server/services/ai/catalog.ts`: 15 s, dropped at once
   by cache scopes `ai` and `all` on every node). An entry is kept only when
   its provider is enabled and its key decrypts, the model is enabled
   (`selectable`) and not retired (a suggestion's shutdown day counts), it is
   not dead or cooling in `ai_model_health`, and, under ENFORCED, it has an
   open rate card with INPUT and OUTPUT. When health alone rules out every
   entry, the one whose mark ends first is kept. The Super Admin's budget
   (`failover`) replaces the defaults below.
4. **Legacy platform default** (`source: 'legacy_default'`):
   `app_runtime_config.default_ai_provider` (flat or nested shape) plus its
   optional `fallback_models`: model ids of the **same provider**, tried with
   the same key and endpoint. Stored as an array or as the Super Admin form's
   free text (comma, semicolon or newline separated); at most 5; invalid ids
   and the head model are dropped. Used before 307, while no routing is saved,
   or when nothing in the chain is usable (and by apps that cannot decrypt:
   owner decision 7, below).
5. **Nothing** → `null`: "No AI provider configured" and the `no_ai_provider`
   handoff, as before.

A JSON-mode call (topic guard, nudge, KB worker) skips chain models that
cannot answer in JSON (Anthropic: its runtime handler ignores `jsonMode`), a
tools call those without tools (`entriesForNeeds`; it never empties a route).

`resolveAIConfig()` keeps its signature: it returns `entries[0]` with the route
on a non-enumerable, Core-only `route` field. Only the entry being executed is
sent to the runtime (`toWireConfig` in `runtimeClient.ts`), so the chain and
other providers' keys never travel, and each attempt sends its own model in
the request too (the runtime prefers `request.model`). A bare
`{provider, model}` config (engine test doubles, hand-built configs) is a
single-attempt route. Any explicit `request.model`, even one equal to the
head, pins the call to that one model and is price-checked on it. The
playground no longer sends one: it passes a config pinned to the model it
checked ("Workspace model choice", Playground, below).

## Deadlines and attempts

| Caller | Deadline (whole call) | Attempts (provider calls) |
|---|---|---|
| Interactive: visitor turn, Say-now, operator assist, playground, topic guard | 40 s | 3 |
| Background: KB worker (`latencyClass: 'background'`), test harness / regression, Brand Radar, nudge | 90 s | 4 |

With a saved routing, Super Admin → Providers → AI → Routing sets the budget:
its deadlines replace both rows', its attempt cap applies to interactive calls,
and background calls keep at least their own cap (4).

- Each attempt gets a Core-side timeout of `min(45 s, deadline − elapsed)`
  (`runtimeComplete(…, {timeoutMs})`); nothing changes on the wire. A Core
  abort leaves the runtime's provider call to finish on its own (the provider
  may bill the platform; the customer is not charged).
- No new attempt starts with less than 3 s left.
- Overrides (bounded env ints): `AI_FAILOVER_INTERACTIVE_MAX_ATTEMPTS`,
  `AI_FAILOVER_INTERACTIVE_DEADLINE_MS`, `AI_FAILOVER_BACKGROUND_MAX_ATTEMPTS`,
  `AI_FAILOVER_BACKGROUND_DEADLINE_MS`.

## Failure classes

The classifier is `shared/ai/failover.ts` (pure). Core prefers the runtime's
`errorClass`, then `providerStatus`/`providerCode`; a runtime still on the old
code sends only a message, so message heuristics are the last resort.

| Class | Signals | Fail over? | Health memory |
|---|---|---|---|
| `model_unavailable` | 404, 410; 400/403 "model … not found / does not exist / decommissioned / deprecated / no access" | yes, next entry | model **dead 6 h** |
| `model_incompatible` | 400 `unsupported_parameter` / `unsupported_value` (after the runtime's one re-shape) | yes | model dead 6 h |
| `auth` | 401; a 403 not about a model; a 400 "API key not valid" (Gemini `INVALID_ARGUMENT` / `API_KEY_INVALID`) | yes, **skipping every remaining entry of that provider** | provider cooling 10 min |
| `provider_quota` | 402; 429 `insufficient_quota`; "insufficient credits"; a 400/403 "credit balance is too low" (Anthropic) | yes, skipping the provider | provider cooling 15 min |
| `rate_limited` | 429 after the runtime's own retries | yes | model cooling 60 s |
| `overloaded` | 500-504, 529, `overloaded_error`, Gemini `UNAVAILABLE` | yes | 3 failures in 2 min → cooling 60 s |
| `timeout` / `network` | runtime budget, connection errors, Core per-attempt abort | yes | 2 failures in 2 min → cooling 60 s |
| `unsupported_provider` | a vendor newer than the deployed runtime | yes, skipping the provider | none |
| `unpriced` | ENFORCED, no open rate card: **skipped before any provider call** | yes | none (does not burn the provider) |
| `bad_request` | any other 400/422, context length | **no** | none |
| `content_filter` | safety block | **no** | none |
| infrastructure | `runtime_not_configured`, `runtime_unreachable`, `runtime_unauthorized`, `contract_mismatch`, `invalid_request`, `internal_error` | **no** (another model cannot help) | none |
| billing | any `AiBillingError` (`ai_allowance_exhausted`, `billing_rate_not_configured`, …) | **no**, it propagates | none |
| `unknown` | an old runtime's `provider_error` the heuristics could not place | yes (any answer beats none) | counted as overloaded |

- **Empty output** is not a failover class: the engine keeps its one
  same-model retry with a larger output budget.
- **When every attempt fails** (or the attempts/deadline run out after
  fail-over-able failures), Core throws `AiFailoverError`: an `AiRuntimeError`
  with code `provider_error` (existing catch blocks keep working) carrying
  `.attempts` and `.lastError`. A non-failover class rethrows the original
  error unchanged. In the visitor engine (`generationStage.ts`), an
  `AiFailoverError` on an **auto-reply** turn **hands the conversation to the
  team** exactly like a missing provider (`no_ai_provider`; owner decision
  1); a suggestion (operator-facing) turn only logs the failed run. Before
  either handoff (this one and the workspace-credit one) the turn passes the
  same post-generation freshness check as an answer: if an operator took
  over or replied, or the visitor wrote again, during the attempts, the turn
  is skipped. The run log records the attempted models
  (`attempted_models`, `attempts`).
- **Workspace credit.** `detectLimitErrorReason` reads Core's `AiBillingError`
  first (`ai_allowance_exhausted` → `no_credits`). A provider's own
  "insufficient credits" text is the platform's vendor account running dry
  (`provider_quota`), never the workspace's credit.

## Health memory

`server/services/ai/health.ts`, in process; keys are `(provider, model)` and
`(provider, '*')`. Since 307 each **state change** is also written to
`ai_model_health` (`server/services/ai/healthPersistence.ts` →
`catalog.ts persistHealthTransition`: unless it repeats exactly what this
process last wrote (same state, same end). A recovery (`ok`), a model turning
dead and a mark renewed after it ran out are written at once, never
deferred, so the final recovery is never lost, not even to the restart every
merge brings. Any other mark (cooling, quota, a rejected key) within 30 s of
the entity's last write is written once at the gap's end with the latest
mark, conditionally: never over a row another process wrote since (it
compares `updated_at`). The backend writes pending ones on shutdown; a lost
one fails open. A model flipping cooling ⇄ ok on every request therefore
costs a couple of writes and 'ai' reloads, not one per request. Only a successful
write is remembered; the error redacted) and published as cache scope
`ai`, so every other node's snapshot reloads and skips a dead model at once.
Super Admin → Providers → AI → Health → **Clear** sets the row back to `ok`
and publishes `ai_health_clear:<provider>|<model>`, which drops the mark from
every process's memory (and what each process last wrote). The API and the
AI-calling workers start this; before 307 the writes are no-ops.

Only marks earned with the platform's own credential are shared: the
platform chain's always, the legacy row's only in a process that can decrypt
the platform's keys (a worker without `PLUGIN_SECRETS_MASTER_KEY` may hold an
old plaintext key the Super Admin has since rotated; its marks stay in its
memory). A workspace's own key (BYOK, `endpointScope: 'workspace'`) is never
recorded at all: it says nothing about the platform's health.

- After a cooldown an entry is **half-open**: one request probes (others skip
  it for up to 45 s); a success clears it, a failure cools it again at once.
- Health never leaves zero attempts: when every entry is marked, the one whose
  mark ends first is still tried. Under ENFORCED, unpriced entries are dropped
  first, so this applies to entries that can be attempted; if priced entries
  exist but none could be attempted, the call ends as an `AiFailoverError`
  (handoff), never as a billing error.
- A restart clears the in-process memory; a persisted dead mark still keeps
  the platform chain off that model until it ends (6 h) or is cleared.

## Billing of attempts

(`docs/AI_BILLING_ARCHITECTURE.md`, "Failover attempts".)

- One Run wraps every attempt. A standalone Run is opened once with the head
  model (its request hash includes `model`, so it is not reopened per attempt).
- One logical completion is one step seq; its attempts are `attempt_no` 1..n.
- A failed attempt is a step closed `FAILED` with **no usage event**: it costs
  nothing. `ctx.stepSeq` (which callers read as "billable usage happened")
  moves only when usage is recorded.
- The attempt that answered is priced with **its own** provider and model;
  `ai_runs.fallback_kind = 'MODEL_FAILOVER'` when more than one attempt was
  made. The customer pays the model that answered: the old `PLATFORM_FALLBACK`
  "never more than the chosen model" cap is removed (owner decision 3).
- **ENFORCED** (both brands): a model without an open rate card is never
  called (no price, no route); the reservation is sized from the route's first
  priced model (`ctx.reservationBasis`; the engine turn, Say-now and operator
  assist pass the route's fallbacks as `estimate.candidates`); before an
  attempt on any other model (a fallback, or an entry health moved to the
  front) the reservation is topped up to that model's worst case
  (`ensureBudgetForAttempt`), and a denial ends the loop with
  `ai_allowance_exhausted` (the limit handoff), never a failover. Only an
  ACTIVE reservation is topped up: a resumed run whose reservation is already
  settled or released proceeds without a top-up, so no balance is locked
  that nothing would release.
  When no model of the route is priced the call fails with
  `billing_rate_not_configured` before any provider call.

## AI Runtime contract additions (contract still `'1'`)

- Error payload: optional `providerStatus`, `providerCode`, `errorClass`. An old
  Core ignores them.
- `provider_error` is answered **424** (was 502). The backend reaches the
  runtime through Cloudflare (`AI_RUNTIME_URL=https://ai.webyar.ai`), which
  replaces an origin 5xx body with its own HTML page: on 2026-12-16 Core saw
  only "AI runtime responded 502". Core parses the JSON body whatever the
  status, so old Core ⇄ new runtime and new Core ⇄ old runtime both work. A
  non-JSON 5xx (a proxy page) is reported as `runtime_unreachable` with its
  status.
- `AIResponse.provider` is the configured vendor (not always `openai`);
  `providerModel` carries the provider-reported id for logs. `model` stays the
  requested id: it is the rate-card key.
- `POST /internal/ai/models {config}` → `{ok, models: [{id, displayName?,
  contextWindow?, maxOutput?, kind?, pricing?}]}` for OpenAI-compatible
  vendors (`/models`, as `{data: [...]}` or a bare array; OpenRouter's prices
  converted to USD per 1M tokens; any other body is an error, never an empty
  list),
  Anthropic (`/v1/models`) and Gemini (`/models`). Core: `runtimeListModels`.
  An older runtime answers 404 → "AI runtime not updated yet".
- **OpenAI request shaping**: gpt-5 and every later generation (`gpt-6-luna`,
  `gpt-6.1-terra`, …) and the o-series take `max_completion_tokens` and no
  `temperature`. When OpenAI still answers 400 `unsupported_parameter` /
  `unsupported_value` naming `max_tokens`, `temperature` or
  `reasoning_effort`, the runtime re-shapes **once** inside the same call.

## Rollout

- No migration. Deploy order does not matter (backend, runtime and workers
  auto-deploy at different minutes; every new field is optional).
- After the runtime (21, RESPOK 30) is live, `gpt-6-luna` works. PR 1 alone
  (before PR 2's panel) set it through the generic Providers → AI form's
  Default Model and Fallback Models fields; **since PR 2 those fields are
  gone** and the chain is set in Super Admin → Providers → AI → Routing (see
  "Super Admin runbook" below). Each model needs its own open rate card under
  ENFORCED, or it is skipped (USD per 1M on 2026-12-16: `gpt-6-luna` in 0.10,
  out 0.50; `gpt-5.4-nano` in 0.20, out 1.25).
- Check: a playground run with `gpt-6-luna`; `ai_usage_logs` rows with
  `metadata->'attempts'` show failovers.
- The way back for the failover alone: a chain of one model (Routing), which
  behaves like the old single call except that a failed turn hands the
  visitor to the team.

## Super Admin runbook (PR 2, migration 307)

Super Admin → Providers → **AI** is its own panel (`src/features/aiModels`,
`CUSTOM_PANELS` in `src/pages/admin/ProvidersPage.tsx`) over
`/api/admin/ai` (`server/routes/adminAiModels.ts`, client
`src/lib/aiModelsApi.ts`, copy `src/i18n/adminAiModels.ts` in en, fa, tr).
Every route is for platform admins only, every write is audited
(`audit_logs`: `admin.ai_provider.*`, `admin.ai_model.*`,
`admin.ai_routing.changed`, `admin.ai_health.cleared`; never a key), and
before 307 every route answers **409 `migration_required`** (the AI keeps
working on the legacy row meanwhile).

### Data (migration 307)

- `ai_platform_providers`: one row per vendor the AI Runtime supports
  (`shared/ai/providerIds.ts`; the panel's list is `CATALOG_PROVIDERS` in
  `shared/ai/modelCatalog.ts`, pinned to it). The key is `api_key_enc`, an
  AES-256-GCM envelope under `PLUGIN_SECRETS_MASTER_KEY`
  (`server/services/ai/providerStore.ts`); a browser only sees `secretSet`
  and `api_key_fingerprint`. Kept by Super Admin's data reset
  (`admin_reset_settings_tables()`).
- `ai_models` gains `lifecycle` (active, deprecated, retired), `selectable`
  (in the routing), `workspace_selectable` (offered to plans with
  `ai_model_choice`, PR 3), `capabilities`, `source` (rate_card, sync,
  catalog, manual) and `provider_seen_at`.
- `ai_model_health`: the persisted marks (may be purged).
- `app_runtime_config.ai_model_routing`: `{version, chain: [{provider,
  model}], embedding: {provider, model} | null, failover: {max_attempts,
  interactive_deadline_ms, background_deadline_ms}, updated_by, updated_at}`.
  Written **only** by `PUT /api/admin/ai/routing`; the generic runtime-config
  PUT and DELETE refuse it (and `ai_conversation_profile`).
- Prices stay where they were: the append-only `ai_rate_cards` (USD per 1M
  tokens). "Edit price" calls `ai_publish_rate_card` (a new version; the old
  one closes; Finance → AI keeps the history) and publishes `ai`, so every
  node's rate memo and billing mode reload at once.

### Tabs

1. **Providers.** A card per vendor: Enabled, the key (a password field never
   filled from the server; blank keeps the stored key; **Remove key** turns
   the vendor off), the endpoint where the runtime has no default (https
   only), the organisation id where the vendor takes one, **Test** (a short
   call through the AI Runtime with the stored key; the result and latency
   are kept) and **Sync models** (the runtime's `/models`: new ids are added,
   not enabled and without a price; every listed id gets `provider_seen_at`).
2. **Models and prices.** Every model across vendors, **cheapest
   conversation first**: status (active, deprecated, retired, retires on,
   not listed by the provider, not answering, its place in the chain),
   capabilities, the provider's price (USD per 1M in · out), the customer's
   price per 1M and per conversation, **Enabled** and **Workspaces may
   choose**, Test, Edit price, and the price history in Finance → AI.
   **Import suggestions** adds the known models of `shared/ai/modelCatalog.ts`
   (OpenAI's Standard list prices read 2026-12-16, with shutdown days where
   announced) **without** enabling them or publishing a price: each price is
   confirmed in Edit price ("Use it" fills the list price). **Add model by
   id** checks the id with a test call first.
3. **Routing.** The default model (only enabled, priced, not retired models
   on a usable provider are offered, each with its price per conversation),
   the ordered fallbacks (up and down), the most attempts and the two time
   limits, the embedding provider (OpenAI-compatible vendors with a key;
   always `text-embedding-3-small`) and **Test chain** (one short call per
   entry). A new default opens a confirmation with the old and new price per
   1M, per conversation and the resulting "≈ N conversations" of each
   Human + AI plan's monthly credit, counted with the pricing pages' own
   function (`aiConversationsEstimate`), and a note whether the website
   follows (the public-prices switch). Saving publishes `all`: new messages
   use it at once. The **token profile** card sits above the routing (see
   "Prices follow the model").
4. **Health.** Every mark with its end, last error (redacted) and last
   success, and **Clear**.

Banners: a chain model dead or not listed by its provider (or retired), no
encryption key on the server, no AI Runtime, an incomplete price (FX or
multiplier missing), no routing yet, no embedding provider, and the legacy key
still to move.

### No price, no route

The server refuses with **422 `price_required`** to enable a model, offer it
to workspaces, or put it (or the embedding provider) in the chain without an
open rate card (INPUT and OUTPUT; EMBEDDING_TOKENS for the embedding model).
A retired model cannot be enabled (`model_retired`); a model in the chain
cannot be disabled or retired (409 `in_routing`: take it out first). Without
a customer price (no open USD→IRR rate, no global sell multiplier or, outside
Iran, no wallet rate) nothing can be enabled or routed: 422
`price_incomplete`, and the screen locks the switches. `text-embedding-3-small`
is an embedding model on every vendor that serves it (its price is
EMBEDDING_TOKENS), and the Routing tab lists an embedding provider only once
that model has a price there.

A stored key goes only where it went: a save that moves a provider's
endpoint (another base URL, or back to the vendor's default) must carry the
key again (400 `missing_field`, `apiKey`), or the stored key would reach
whatever host was typed.

### Prices on the screen

- Provider prices: always USD per 1M tokens (what the card stores).
- Per conversation: `profile.input_tokens × in + profile.output_tokens × out`
  (`shared/ai/conversationCost.ts`, fixed-point), × the open USD→IRR rate ×
  the global sell multiplier, in the wallet's unit. Until the profile is
  measured (`ai_conversation_profile`, PR 4) it assumes 4,000 input and 500
  output tokens, and the screen says so. A measured profile replaces the
  assumption at once in the sort order, the confirmation, the billing
  page's estimates (plan picker, AI card, packs) and the workspace model
  card; the website's pricing pages follow it only with the public-prices
  switch on.
- **Iran**: shown as Toman (`src/lib/money.ts`), never Rial.
- **International**: USD (or TRY in a Turkish region) through
  `billing_ai_wallet_rate`; never Rial or Toman. A missing FX rate or
  multiplier reads "price incomplete" and blocks enabling a model.

### The legacy row and the workers (owner decision 7)

Workers 17 (Intelligence) and 22 (Regression), and RESPOK's twins, build AI
calls that may not decrypt the new keys until the owner copies the
(unchanged) `PLUGIN_SECRETS_MASTER_KEY` to them; until then a provider whose
key does not decrypt is unusable there and they keep the legacy
`default_ai_provider`. So **every routing save mirrors the chain into that
row**: the first chain entry on the legacy row's own provider (the head,
whenever the head is on that provider) becomes its `model`. Only `model` is
written: the provider, the plaintext key and the row's shape stay as they
are, and no new plaintext key is ever written. The save's answer and audit
row say what happened (`updated`, `unchanged`, `no_legacy_row`,
`no_legacy_provider_in_chain`). The KB worker passes the master key into its
hand-built config, and the AI-calling workers (`intelligence`,
`regression-runner`) listen on the cache bus (one connection each), so a
change reaches them at once.

"Move the current key here" (`POST /api/admin/ai/import-legacy`) encrypts the
legacy key into its provider's row (enabled) with its endpoint (an endpoint
the store would refuse, not https, is refused: 422
`legacy_base_url_invalid`, never dropped for the vendor's default), adds its
model to the catalog and, when that model has an open price, enables it and
puts it first in the chain, followed by the row's same-provider
`fallback_models` that have a price (the others are named in the answer).
The plaintext copy stays.

**The legacy row's editor** is now the "Earlier single-provider setting" card
under Providers: it says what the row still does and offers one action,
**Remove the plaintext key** (`POST /api/admin/ai/legacy/remove-key`,
audited as `admin.ai_legacy_key.removed`): only `api_key` goes; the provider,
the model the routing save mirrors and the row's shape stay. Do it **only
once every app that calls AI holds the master key** (the backend,
Intelligence, Regression, on both brands): after it, an app that cannot
decrypt has no AI. Until then, removing a vendor's key or turning it off in
Providers stops it in the chain, but calls can still fall back to the legacy
row while it holds that vendor's key (the Remove-key dialog says so).

### Embeddings

`server/services/ai-agent/embeddings/index.ts`: the workspace's own key
(BYOK), else the routing's embedding provider, else the legacy row (when it
is OpenAI-compatible), else keyword search. Never failed over to another
model: stored vectors and `embedding_model` must match.

### Nightly catalog check

`server/services/ai/catalogSync.ts`: hourly ticks on the API, one replica at a
time (ticker lease `ai_catalog_check`); each enabled provider is listed again
once its last sync is 20 h old. A chain model the provider no longer lists is
logged and shown as "not listed by the provider" with a banner, before the
vendor retires it. An older runtime without `/models` makes it a no-op.

### Alerts (owner decision 8)

`server/services/ai/healthAlerts.ts`. When a model is marked dead because its
provider retired or refused it (`model_unavailable`, `model_incompatible`), a
provider's key is rejected (`auth`, model `*`) or its quota runs out
(`provider_quota`, model `*`):

- **Dashboard banner**: Super Admin's dashboard (`/admin`) shows
  `AiHealthBanner` (`GET /api/admin/ai/alerts`: those marks while they last,
  chain models first) with the provider and model and a link to Providers →
  AI. It answers an empty list before 307, never 409.
- **Email** to every platform admin (`user_roles.role = 'admin'`), through
  `sendPlatformEmail` (the email provider registry, the suppression list, the
  brand's layout), as the stored template **`ai_model_alert`** (migration
  307b: fa, en and tr for both editions; listed in Super Admin → Branding →
  Email templates, where it can be edited). Its values are
  `{alert_title}`, `{what}`, `{todo}`, `{last_error}`, `{action_url}`
  (`server/services/ai/healthAlertWords.ts`); while the row is missing the
  sender's own text goes out. It says what happened and what to do; it names the
  provider and the model, never a key (the provider's error is redacted again
  and cut to 300 characters). Language: each admin's dashboard language when
  the platform's email languages include it, else the region's first one
  (Persian only in Iran). The words are `AI_ALERT_WORDS` (en, fa, tr), no
  brand name.
- **At most once per 6 h per (provider, model | `*`), across every process**:
  the slot is claimed with one conditional UPDATE of
  `ai_model_health.last_alerted_at` (`claimAiAlertSlot`); the row's lock
  makes a simultaneous second claim match nothing.
- **Best-effort**: started from the health persistence after the mark is
  written, never awaited by the AI call; every failure is only logged. When
  no mail went out (no admin, every send refused) the slot is given back, so
  the next mark tries again. Marks that are not shared (above) never alert.

### Rollout after the deploy (each brand, its own Super Admin)

0. WebYar: migrations 307 and 307b applied by hand before the merge
   (CLAUDE.md ledger); RESPOK: its migrator on push.
1. Providers → AI → **Move the current key here** (or type the OpenAI key).
2. Add the other vendors' keys when the owner provides them; **Test** each.
3. **Sync models**, **Import suggestions**.
4. Publish prices (Edit price → Use it, or the owner's prices), including
   `text-embedding-3-small` (EMBEDDING 0.02).
5. Routing: default `gpt-6-luna`, fallback `gpt-5.4-nano` (and a second
   vendor's model when there is one), embedding provider OpenAI; **Test
   chain**; Save.
6. Check `/admin/pricing/coverage` (Finance → AI) shows no missing rate for a
   chain model.
7. Later: copy `PLUGIN_SECRETS_MASTER_KEY` to Intelligence (17, RESPOK 34) and
   Regression (22 and RESPOK's), then blank the legacy plaintext key.

The way back: delete the `ai_model_routing` row by hand (the generic route
refuses it) or empty the chain's usable models; the legacy row then answers,
as before 307, with the model the last routing save mirrored into it (not
necessarily the one it held before PR 2) and while it still holds its key.

## Workspace model choice (PR 3, migration 308, plan key `ai_model_choice`)

The owner's request (2026-12-16): workspaces may choose their model through
their plan, when the Super Admin allows it on the plan; on now for «تجاری +
هوش مصنوعی» (`business-ai`) on both brands.

### Who and what

- **The plan**: `ai_model_choice` (`server/services/billing/capabilityRegistry.ts`),
  off by default, set per plan only (Super Admin → Plans). No migration names
  it. One rule, `shared/aiModelChoice.ts`.
- **The models on offer**: those the Super Admin enabled (`selectable`) and
  offered to workspaces (**Workspaces may choose**, `workspace_selectable`),
  not retired, with an open price (input and output) and on an enabled
  provider whose key decrypts. "No price, no route" holds here too.
- **Who changes it**: the workspace's owner and admins (403
  `owner_or_admin_required` otherwise); every member sees the card. Without
  the key: a locked card (the plan line and an upgrade link), no model names.

### Data (migration 308)

`public.workspace_ai_model_choice`: one row per workspace (`workspace_id` PK,
FK to `workspaces` ON DELETE CASCADE; `provider`, `model_key`, `chosen_by`,
`chosen_at`). Server-only (RLS on, `service_role` only), no definer function,
writes no data. No foreign key to `ai_models` on purpose: the resolver checks
the catalog on every read. Super Admin's data-only purge keeps it like every
workspace setting (`admin_reset_settings_tables()` re-created: 307's list plus
this table); the full purge removes it.

### Routes

`server/routes/ai-agent/modelChoice.ts`, both behind
`requireModule('ai_assistant')`:

- `GET /api/ai-agent/model-choice?workspaceId=`: `{access: locked|view|edit,
  currency, options[], choice, catalogOk, monthlyCreditIrr, estimateAssumed,
  available}`.
  `options` are the offered models, cheapest first, each with
  `costPerConversation` (the account's currency: IRR in Iran, shown as Toman;
  USD/TRY elsewhere through `billing_ai_wallet_rate`, never Rial) and
  `conversationsWithCredit` (the plan's monthly AI credit,
  `billing_plan_ai_allowance`, divided by the cost). The cost is
  `shared/ai/conversationCost.ts` over the open card, FX, the conversation
  profile and the sell multiplier the workspace's billing charges (its
  WORKSPACE policy, else GLOBAL: `priceContextFor(config, currency, edition,
  workspaceId)` in `server/services/ai/customerPrice.ts`; the Super Admin's
  edition-wide list omits `workspaceId` and keeps GLOBAL). `choice.inUse` is
  false when the saved model is no longer on offer, null while the catalog
  cannot be read (`catalogOk: false`). Locked: `options: []`, `choice: null`.
- `PUT /api/ai-agent/model-choice` `{workspaceId, choice: {provider, model} |
  null}` (null: "Platform default"; a model id up to the catalog's 160
  characters, `isValidModelId`): 503 `catalog_unavailable` while the catalog
  cannot be read (a choice, or clearing a stored one; the GET then answers
  `catalogOk: false` and `inUse: null`, and the card saves nothing), 403
  `owner_or_admin_required`, 403
  `plan_upgrade_required`, 400 `model_not_available` (not on offer), 409
  `migration_required` (before 308). Audited (`ai.model_choice.update`),
  publishes cache scope `ai`.

### Resolution

`resolveWorkspaceChoice` (`server/services/ai/routing.ts`) after BYOK and
before the platform chain: the saved row (a 15 s per-workspace cache,
`server/services/ai/workspaceModelChoice.ts`, dropped by `ai` and `all` on
every node), then the plan key (`checkEntitlementFromDB`, 60 s, dropped by
`entitlements`), then the catalog snapshot. A workspace that never chose costs
one cached primary-key read and no plan read. The head is the choice, then the
platform chain without that model, with the Super Admin's budget. While no
platform chain is usable (none saved yet), the legacy default and its
fallbacks follow the choice instead, as they answer every other workspace;
their health follows the legacy rule (`route.entrySources`, `healthIsShared`),
not the choice's. The choice is
skipped (the platform chain answers as for everyone) when the plan does not
have the key, the model is not on offer, it is dead or cooling, or it cannot
serve the call (a JSON call on a model without JSON). A saved choice is never
deleted for any of these: it applies again when the plan or the model comes
back. A BYOK workspace keeps its own key alone. The choice and model names
never reach visitors: the widget snapshot still carries only `providerReady`.

### Playground

`modelOverride` (+ optional `modelProvider`) is accepted only for the
workspace's effective head model (whatever the plan) or, with the key, a model
on offer (`server/services/ai/playgroundModel.ts`); anything else is 400
`model_not_available`. The call runs pinned to that model on its own provider's
key (one attempt, no failover). The page lists "Automatic" plus the models from
the GET above; the hard-coded model list is gone.

### Settings → Providers

The workspace AI card is gone (it wrote `workspace_provider_settings`, which
the resolver never read). `GET /api/workspace-integrations/:ws/providers` and
the PUT's answer carry `secretSet` (the names of the stored secrets), never
`secrets`; the PUT keeps a stored secret sent blank or left out (`null`
removes it), so the webhook card sends only a new signing key. Nothing on the
server reads the AI row's or the webhook row's secrets.

### Rollout

0. WebYar: migration 308 applied by hand before the merge (CLAUDE.md ledger);
   RESPOK: its migrator on push. Before 308 the card reads, the resolver keeps
   the platform chain and the PUT answers 409.
1. After the deploy, on each brand: Super Admin → Providers → AI → Models and
   prices: turn on **Workspaces may choose** for the models to offer (enabled
   and priced).
2. Super Admin → Plans → «تجاری + هوش مصنوعی» (`business-ai`, check first:
   `select slug, name, localized->'fa'->>'name' from billing_plans where
   pricing_group='human_ai'`): turn on **Choose the AI model**. Record the date
   and actor in CLAUDE.md and the knowledge base.
3. Check from a `business-ai` workspace: the card lists the offered models with
   their prices; pick one; the playground answers with it; a workspace on
   another plan sees the locked card.

The way back: turn the key off on the plan (every saved choice is then
ignored, nothing is deleted), or turn off **Workspaces may choose** on a model.

### Prices follow the model (PR 4, no migration)

What customers read as "≈ N conversations" follows a model, not a fixed
amount (`server/services/ai/conversationPricing.ts`; pricing-page fields:
`docs/billing/SIMPLE_BILLING.md`, "`ai_credit`"), by two rules (design
§2.10, owner decision 11):

- **The website** (`GET /api/plans` `ai_credit`): the effective platform
  default at the GLOBAL multiplier and the measured profile, only once the
  switch below is on; until then, and whenever anything is missing, 5000
  Rial.
- **The panel** (the billing page's plan picker, AI card and packs): always
  the model, whatever the switch, at the workspace's own multiplier and with
  PR 3's profile reader (`customerPrice.ts` `readConversationProfile`: the
  measured profile, else the 4,000 / 500 assumption), the same inputs as the
  model card (`GET /api/ai-agent/model-choice`), so the two never disagree.
  5000 Rial only when an input is missing (no priced model, no FX rate or
  multiplier).

- **One conversation** = the model's open rate card (USD per 1M) × the
  token profile × the open USD→IRR rate × the sell multiplier, in Rial (`conversationCostIrr`, the same function as the
  catalog's per-conversation price and the confirmation). A display
  estimate: the charge stays each turn's usage at its rate card.
- **Which model.** Public: the effective platform default, the first chain
  entry that is enabled, on a usable provider, priced and neither retired
  nor dead (owner decision 2: a cooldown does not move public numbers; a
  dead or retired head does); without a chain, the legacy row's model if it
  is priced. A workspace: the model it SAVED (PR 3), read from the saved
  choice and the catalog (enabled, offered to workspaces, priced, not
  retired, not dead; a cooldown does not move it), never from the live call
  route, and only on a plan with `ai_model_choice`: the plan picker counts
  each other plan at the platform default (that plan would use it), and the
  AI card uses the saved model only while the current plan allows choosing
  (`server/services/ai/pricingChoice.ts`, over PR 3's uncached
  `readStoredChoice` (a read failure is "unknown", never "none"),
  `workspacePlanAllowsChoice` and `isOfferedIn`, plus the dead check).
  Everything else reads the platform default.
- **Model names.** The public pricing pages show the effective default's
  display name only (`ai_credit.model.display_name`, design §2.10: a public
  page, not a workspace). In the panel (owner decision 5) a workspace whose
  current plan lacks `ai_model_choice` sees the same counts with no model
  named: `ai_conversation_model` and the AI card's `model` are `null`. Nor
  is one named while the saved choice cannot be judged (an unreadable
  catalog or a failed read): the count is then the platform default's.
- **Multiplier.** A workspace's figures use the multiplier its billing
  charges (its WORKSPACE sell policy, else GLOBAL: `resolveSellPolicy`); the
  website and the Super Admin's list use GLOBAL.
- **The token profile** (`app_runtime_config.ai_conversation_profile`:
  `input_tokens`, `output_tokens`, `window_days`, `measured_at`,
  `measured_by`, `sample_size`, `use_for_public_prices`). Routing tab →
  **Measure (last 30 days)** (`POST /api/admin/ai/profile/measure`): every
  `agent_turn` run of the last 30 days with a conversation, its usage events
  summed (input with its cached part, which errs towards fewer
  conversations; output), divided by the number of conversations; it shows
  the sample size and the AI turns read (at most 50,000 turns, newest
  first; it says when it cut). Nothing is saved until **Save this profile**
  (`{ confirm: true }`: the server measures again and saves that, audited
  `admin.ai_profile.measured`). No conversation in the window: 422
  `no_sample`. The generic runtime-config route refuses the key.
- **The switch** "Use the measured profile for public prices" (`PUT
  /api/admin/ai/profile/public-prices`, audited
  `admin.ai_profile.public_prices`; it needs a saved profile, 422
  `profile_required`) is **off by default** (owner decision 11) and governs
  the website only: while it is off the pricing pages keep
  `AI_CONVERSATION_COST_IRR` (5000 Rial), as before PR 4. The panel and the
  model card use the saved profile whatever the switch, so saving a profile
  moves them at once and leaves the website alone. A later measurement keeps
  the switch as it is, so with it on a saved re-measurement moves the
  website too. Both writes are
  compare-and-set on the row's `updated_at` (a changed row is read again):
  a save writes only the token fields and the switch only the switch, so
  neither undoes the other, and a failed read is refused (500
  `storage_error`), never read as "no profile". The card's sentence is
  about the website: "on" only when the server really counts the website
  with the model; on but on the fixed amount (the default's price, the rate
  or the multiplier missing) it says so.
- **Fallback.** On the website anything missing (no profile, no priced
  chain model, no FX rate or multiplier, a failed read) keeps 5000 Rial; the
  plans list never fails for it. The website's numbers are memoized 60 s per
  process and dropped by cache scope `ai` (a profile save, the switch, a
  price publish). In the panel a saved model that cannot be priced falls
  back to the platform default, and 5000 Rial answers only when no model can
  be priced.
- **Currency.** Iran: Rial stored, Toman shown. International: the
  customer's USD or TRY through `billing_ai_wallet_rate`, never Rial or
  Toman. The AI card's cost of a conversation is sent unrounded (minor
  units with decimals: a price is never floored like a balance) and shown
  with up to 4 decimals ($0.0173, $0.0026), hidden only when it would read
  as zero (under 0.005 of a cent or kuruş; under 5 Rial, 0 Toman). The plan
  picker's and a pack's "≈ N conversations" are rounded down like the wallet
  line and the model card, never the pricing pages' rounding (which pads to
  at least 10): only the website rounds that way.

#### Rollout of PR 4 (each brand, its own Super Admin)

1. After the merge the website serves the same numbers as before (the
   switch is off): check `GET /api/plans` on `api.webyar.ai` and
   `api.respok.app` — every `ai_credit` has `cost_per_conversation_irr`
   5000 and `model` `null`, and the conversations are unchanged. The billing
   page's plan picker and AI card already follow the model (with the 4,000 /
   500 assumption until a profile is saved) and agree with the model card.
2. Providers → AI → Routing → **Measure (last 30 days)** on WebYar, then on
   RESPOK. Check the sample size (a few dozen conversations at least) and
   that the tokens are plausible against the 4,000 / 500 assumption; the
   "After" column of the default's confirmation shows what the plans would
   read.
3. **Save this profile** on each brand: the billing page and the model card
   move to it at once; the website does not.
4. With the owner's go, turn on **Use the measured profile for public
   prices** on each brand; check `GET /api/plans` (`model.display_name` is
   the chain head, the conversations moved as expected) and the landing
   pages (webyar.ai, the RESPOK site).
5. The way back for the website: turn the switch off (the next request
   reads 5000 Rial again). The panel has no switch: it follows the model.
