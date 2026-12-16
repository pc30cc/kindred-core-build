# AI models: failover, failure classes and billing of attempts

Owner's request (2026-12-16): when a model does not answer, the next model
answers automatically, on both WebYar and RESPOK; the customer pays the price
of the model that was actually used. It started with the 2026-12-16 incident:
OpenAI retired `gpt-5-nano`, the platform default on both brands, and every AI
reply failed. The design is `docs/design/2026-12-16-ai-models.md` (branch
`claude/optimistic-euler-kej3u2`); this page is the runbook of what is built.

This page covers **PR 1, the failover engine** (no migration). The Super Admin
model catalog, encrypted provider keys, per-model prices on the panel and the
workspace model choice come in the later PRs and extend this page.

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

`resolveAIRoute(cfg, workspaceId, needs)` returns `{entries, source}`:

1. **Workspace BYOK** (`source: 'workspace_byok'`): an active
   `provider_configs` row of type `ai` with an `api_key` is used **alone**. A
   platform fallback behind it would change who pays the provider.
2. **Legacy platform default** (`source: 'legacy_default'`):
   `app_runtime_config.default_ai_provider` (flat or nested shape) plus its
   optional `fallback_models`: model ids of the **same provider**, tried with
   the same key and endpoint. Stored as an array or as the Super Admin form's
   free text (comma, semicolon or newline separated); at most 5; invalid ids
   and the head model are dropped.
3. **Nothing** → `null`: "No AI provider configured" and the `no_ai_provider`
   handoff, as before.

`resolveAIConfig()` keeps its signature: it returns `entries[0]` with the route
on a non-enumerable, Core-only `route` field. Only the entry being executed is
sent to the runtime (`toWireConfig` in `runtimeClient.ts`), so the chain and
other providers' keys never travel, and each attempt sends its own model in
the request too (the runtime prefers `request.model`). A bare
`{provider, model}` config (engine test doubles, hand-built configs) is a
single-attempt route. Any explicit `request.model` (the playground's
override), even one equal to the head, pins the call to that one model and
is price-checked on it.

## Deadlines and attempts

| Caller | Deadline (whole call) | Attempts (provider calls) |
|---|---|---|
| Interactive: visitor turn, Say-now, operator assist, playground, topic guard | 40 s | 3 |
| Background: KB worker (`latencyClass: 'background'`), test harness / regression, Brand Radar, nudge | 90 s | 4 |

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

`server/services/ai/health.ts`, in process (each backend process learns on its
own; persistence in `ai_model_health` and the cache-bus fan-out come with the
model catalog). Keys are `(provider, model)` and `(provider, '*')`.

- After a cooldown an entry is **half-open**: one request probes (others skip
  it for up to 45 s); a success clears it, a failure cools it again at once.
- Health never leaves zero attempts: when every entry is marked, the one whose
  mark ends first is still tried. Under ENFORCED, unpriced entries are dropped
  first, so this applies to entries that can be attempted; if priced entries
  exist but none could be attempted, the call ends as an `AiFailoverError`
  (handoff), never as a billing error.
- A restart clears the memory (a retired model then costs one fast 404 per
  process before it is marked again).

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
- After the runtime (21, RESPOK 30) is live, `gpt-6-luna` works. Then, on
  each brand: publish its rate card in Finance → AI (ENFORCED: USD per 1M,
  in 0.10, out 0.50 as of 2026-12-16), set Super Admin → Providers → AI →
  Default Model to `gpt-6-luna`, and **Fallback Models** to `gpt-5.4-nano`
  (priced: in 0.20, out 1.25). Each fallback needs its own open rate card
  under ENFORCED, or it is skipped.
- Check: a playground run with `gpt-6-luna`; `ai_usage_logs` rows with
  `metadata->'attempts'` show failovers.
- The way back: clear Fallback Models (single-model route, as before); the
  failover loop then behaves like the old single call except that a failed
  turn hands the visitor to the team.
