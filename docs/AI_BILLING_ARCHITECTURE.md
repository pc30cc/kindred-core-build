# AI Usage Billing — Architecture

Self-hosted, provider-driven, Express-only. **No Supabase Edge Function is part
of this domain.** All financial logic lives in SQL functions owned by the
database plus the Express services under `server/services/ai-billing/`.

## Domain boundary

| Concern | Owner | Notes |
| --- | --- | --- |
| Analytics / debugging | `ai_usage_logs`, `ai_agent_runs` | unchanged, non-financial |
| Money | `ai_runs`, `ai_run_steps`, `ai_usage_events`, `ai_run_settlements`, wallet tables | append-only where it matters |

Financial state is never derived from the analytics tables and analytics is
never used to charge a workspace.

## Object model

```text
business operation
   └── ai_runs                (1 run per business operation, idempotent)
        ├── ai_run_steps      (each provider call attempt: step_seq = logical call, attempt_no = failover attempt)
        │     └── ai_usage_events   (IMMUTABLE, insert-only, per component)
        └── ai_run_settlements      (exactly one settlement per run)

workspace_ai_wallets
   └── workspace_ai_balance_lots       (PLAN_ALLOWANCE | PURCHASE | ADJUSTMENT | REFUND_COMPENSATION)
        ├── workspace_ai_reservations  → workspace_ai_reservation_allocations (per lot)
        └── workspace_ai_ledger        → workspace_ai_ledger_allocations (per lot)
```

## Invariants

1. **One run per business operation.** `ai_begin_run(operation_key, request_hash)`:
   same key + same hash resumes the same run (real retry); same key + different
   canonical hash raises `idempotency_conflict` — never a silent reuse.
   The hash is built by `canonicalPayload()` from a sorted business payload with
   volatile fields (`requestId`, `attempt`, `timestamp`, `traceId`, …) removed,
   so a retry does not fork a new run and a different prompt cannot hide behind
   an old key.
   **One press is one operation.** Everything a person asks for anew has a key
   of its own: "AI reply now" carries the request's `idempotencyKey` (else a
   random id) in the key and the payload, operator assist and Say-now a random
   id, an indexing job a random id per job. A network retry of the same press
   returns the stored answer (`ai_agent_reply_now_claims`) and is charged once.
   **ENFORCED: a run pays for work only while it is open** (`RUNNING` or
   `USAGE_RECORDED`) with an `ACTIVE` reservation above 0. `beginAiRun` checks
   that on every run it gets back (`runFunding`): a finished run, a refused one
   (nothing could be reserved) or one opened while billing was not enforced is
   not resumed; the work gets a new run (`<key>#<uuid>`) with its own balance
   check, reservation and settlement. A refused run is closed at once
   (`FAILED`, `ai_allowance_exhausted`).
2. **Usage events are immutable.** `ai_ingest_usage_event` takes an advisory lock
   on `(step, component, event key)`, then:
   - identical payload → `NOOP`;
   - different payload → row inserted into `ai_usage_event_conflicts`, run marked
     `UNRESOLVED / INGESTION_CONFLICT`, historical values untouched;
   - new key → `INSERTED`.
   A step whose write fails after the provider answered is written once more;
   when that fails too, nothing is charged for it and the run is marked
   `UNRESOLVED / usage_not_recorded` (Super Admin → AI billing), with its id in
   the error log.
   `UPDATE`/`DELETE` on usage events and on both ledger tables is blocked by the
   `ai_billing_block_mutation()` trigger.
3. **Atomic settlement.** `ai_settle_run` charges, allocates per lot, writes the
   ledger entry and closes the reservation in one transaction, keyed by
   `settle:<runId>` in `ai_billing_commands`; a replay returns the first result.
   A `SETTLED` run stays `SETTLED`: later usage, a second settlement or a late
   failure never reopen it, and a settlement that answers `replayed` puts the
   status back. A settlement is final, so it is never made from totals that
   could not be read: the run waits for recovery instead.
4. **Reservation → settlement, never a double charge.** In `ENFORCED` mode a run
   reserves an estimate before the first billable step (sized from the route's
   first priced model), tops it up before a failover attempt
   (`ensureBudgetForAttempt` → `ensureBudgetForNextStep`, in customer-charge
   IRR), and the reservation is consumed by settlement. The charge leaves the
   lot and its hold once and only the unused rest is released, so a lot's
   `reserved_amount` is always the sum its open reservations hold (415b).
   Credit whose time ends under a hold stays until the last hold is gone; what
   is left then expires with an `EXPIRATION` entry, as in `ai_expire_lots`, so
   the ledger adds up to the balance.
5. **Refund routing is deterministic.** Consumption from purchased balance
   refunds to purchased balance; consumption from a still-active plan allowance
   refunds to that allowance; if the original allowance already expired a
   `REFUND_COMPENSATION` lot is created that expires at the end of the *current*
   cycle — an expired allowance never silently becomes non-expiring credit.
6. **Two-stage FX.** Provider currency → USD with the FX snapshot of *that usage
   event*; USD → IRR with the billing FX frozen at run start. A multi-provider,
   multi-currency run is therefore deterministic and a mid-run FX publication
   cannot change an already-recorded charge.
7. **Pricing is versioned.** Publishing a rate card / FX / sell policy creates a
   new version; each usage event stores the rate-card version it was priced with.
8. **Precision.** All arithmetic runs on BigInt fixed point at 12 decimals
   (`decimal.ts`); rounding happens only at the storage boundary
   (`NUMERIC(24,6)`).

## Failover attempts (2026-12-16)

The failover loop (`runOneCompletion`, `docs/operations/AI_MODELS.md`) runs
inside the one Run of the operation:

- One logical completion is one `step_seq`; each attempt is `attempt_no`
  1..n of it (`allocateStepSeq`, `recordFailedAttempt`, `recordStepUsage` with
  an explicit `{stepSeq, attemptNo}`).
- **A failed attempt costs nothing**: its step is opened with the attempt's
  provider and requested model and closed `FAILED`, with no usage event.
  `ctx.stepSeq` moves only when usage is recorded, so a run whose every
  attempt failed is still failed (`no_billable_usage`), never settled.
- **The answer is priced with the provider and model of the attempt that
  answered** (its rate card, its usage events). `ai_runs.fallback_kind` is
  `MODEL_FAILOVER` when more than one attempt was made; `primary_provider` /
  `primary_model` hold the model that answered.
- **No cap.** The customer pays the model that was used (owner, 2026-12-16):
  the dormant `PLATFORM_FALLBACK` / `userSelectedModel` cap ("never more than
  the chosen model") is removed. Settlement is the sum of the usage events ×
  the frozen multiplier, as recovery already settles.
- **ENFORCED, no price, no route**: a model without an open rate card is never
  called (`isModelPricedForRun`); it is logged as an `unpriced` attempt with no
  step. Before a fallback attempt the reservation is topped up to that model's
  worst case; a denial is `ai_allowance_exhausted` (the limit handoff), never a
  failover.
- `ai_usage_logs` (analytics) keeps exactly one row per logical call, with
  `metadata.attempts` when there was more than one attempt.

## Modes

`app_runtime_config.ai_billing_mode`:

- `METER_ONLY` (default, safe): usage is measured, priced and settled against
  the ledger, but a workspace is never denied.
- `ENFORCED`: reservation is required before billable work. Missing pricing/FX
  fails closed. A workspace with no credit left is always refused. When the
  balance covers the work only in part, the sell policy decides:
  `CAP_AND_ABSORB` (the default: the work runs and the platform absorbs the
  overage, recorded in `platform_absorbed_amount`) or
  `HALT_BILLABLE_EXECUTION`: a run whose estimate cannot be reserved in full
  does not start, and every completion of a run is funded before it is called
  (`ai_allowance_exhausted` otherwise).

No stored mode is `METER_ONLY`. A mode that cannot be read is not: the last
value known counts, else `ENFORCED`, and the next call reads again. Nor is a
workspace's own multiplier replaced by the GLOBAL one when it cannot be read.

## Server wiring

- `server/services/ai/index.ts` — every provider execution goes through a Run:
  the caller's context if supplied, otherwise a standalone run opened here.
  One normalized usage object feeds both the immutable event and the legacy
  `ai_usage_logs` projection.
- `server/services/ai-billing/runContext.ts` — begin / record / budget-guard /
  settle / fail.
- `server/services/ai-billing/recovery.ts` — bounded recovery worker: expires
  stale reservations, settles stuck runs, closes orphans (one that recorded
  usage is settled instead) and expires lots. A row is closed only once the
  credit it held was given back; every step reads the longest untouched rows
  first, and one it cannot finish goes to the back. It promotes an
  `UNRESOLVED` run to `RECONCILED` **only** when its ingestion conflict was
  resolved and all its usage was counted by the provider and priced: a run
  with an estimate (`ESTIMATED`) or a missing price (`billing_config_missing`)
  keeps its label, since usage events never change.
- `server/routes/aiBilling.ts` — workspace summary/history (final numbers only)
  and super-admin pricing, runs, health, mode, credit and refund endpoints. A
  typed amount, rate, price or multiplier that is not a positive number (a unit
  price may be 0) answers 400 and writes nothing. Credit is only ever added by
  hand (`ai_adjust_balance` raises `invalid_amount` for 0 or less, migration
  381c); a deduction is not offered.

## Security

Every financial SQL function is `SECURITY DEFINER` with a pinned `search_path`
and is granted to `service_role` only — `anon` and `authenticated` cannot
execute them (verified: `permission denied for function ai_available_balance`
from a non-service role). Wallet/ledger tables have RLS enabled with no client
policy; they are reachable exclusively through the Express service role.
