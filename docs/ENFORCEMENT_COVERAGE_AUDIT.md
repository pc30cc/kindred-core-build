# Enforcement Coverage Audit

_Last updated: 2026-06-21. Status: **CORE COMPLETE** — see
[PLANS_SYSTEM_HANDOFF.md](./PLANS_SYSTEM_HANDOFF.md). Items below remain
as the per-route source of truth for which surfaces are gated, deferred,
or intentionally ungated._

This audit classifies every plan-relevant backend route surface and records
exactly which middleware (`requireFeature`, `requireModule`, `requireChannel`,
`requireAICredits`, `requireLimit`) is — or is intentionally not — applied.

It is deliberately conservative. Gating is added only where policy is
unambiguous and the risk of blocking legitimate traffic is near-zero.
Everything else is recorded as "ambiguous — deferred" and stays untouched.
Per-limit truth (`max_conversations`, `max_visitors`, `storage_gb`,
`ai_credits_per_month`, `ai_kb_jobs_per_month`) lives in the per-limit
policy docs linked from §6.

## Legend

- **GATED** — middleware attached to this route.
- **ALREADY ENFORCED (in-handler)** — the handler does its own equivalent
  entitlement check (e.g. `checkEntitlementFromDB` / `checkModuleAccess`
  inline) and migrating to middleware would be a refactor, not a fix.
- **SAFE TO GATE NOW** — newly added in Phase 1.
- **AMBIGUOUS — DEFERRED** — policy is unclear or would risk locking out
  in-flight traffic / non-paying users that are intended to keep working.
- **DO NOT GATE** — gating would break the platform (auth, billing,
  admin, public bootstrap, webhooks).

## 1. Already gated (middleware)

| Route | Middleware | Notes |
|---|---|---|
| `POST /api/ai-agent/playground/test` (`server/routes/aiAgent.ts`) | `requireModule('ai_assistant')` | **Added in Phase 1.** Playground is by definition an `ai_assistant` surface; existing per-user rate limit and member auth are preserved. |
| `POST /api/ai-agent/generate-business-description` (`aiAgent.ts`) | `requireModule('ai_assistant')` | **Added (AI Agent route audit + selective gating).** Brand-new optional generate action — calls a real AI completion. Owner/admin auth still enforced in-handler. No in-progress state, so denial blocks only NEW work. |
| `POST /api/ai-agent/learning-candidates/generate` (`aiAgent.ts`) | `requireModule('ai_assistant')` | **Added (same phase).** Discrete generator that drafts new pending candidates. Review / approve / reject / convert routes remain ungated so existing candidates can always be finalized. |

## 2. Already enforced inside the handler

These routes already deny on the same capability the middleware would check.
Migrating them to middleware is **not** part of Phase 1 because the in-handler
logic also coordinates admin bypass, dev-only overrides, or workspace-domain
resolution that the generic middleware does not model.

| Route | In-handler check | Capability key |
|---|---|---|
| `POST /api/ai-kb/jobs` (`aiKb.ts`) | `ensureModulesEnabled` + monthly job count | `knowledge_base`, `ai_kb_builder`, `ai_kb_jobs_per_month` |
| `GET /api/ai-kb/source` (`aiKb.ts`) | `checkModuleAccess` ×2 | `knowledge_base`, `ai_kb_builder` |
| `POST /api/ai-agent/operator/suggest-reply` (`aiAgent.ts`) | `checkEntitlementFromDB('ai_operator_assist')` with explicit dev bypass env var | `ai_operator_assist` |
| Call control plane (`workspaceCalls.ts`, `adminCalls.ts`, `callCenter.ts`) | `loadEffectiveCallChannels` resolves `voice_calls_enabled` / `video_calls_enabled` from global+workspace settings | (effective gates only — see §3) |

## 3. Ambiguous — deferred

These routes look plan-relevant but the correct policy is **not** obvious or
would risk regressions. They are intentionally unchanged. A future focused
pass should resolve each one in isolation.

| Route | Candidate gate | Why deferred |
|---|---|---|
| `server/routes/conversations.ts` (create) | `requireLimit('max_conversations', …)` | A `currentUsageFn` that correctly counts conversations per current period would have to mirror the existing usage-counter semantics; getting this wrong silently blocks customer-facing chat. Defer until a single shared usage helper exists. |
| `server/routes/visitors.ts` (track) | `requireLimit('max_visitors', …)` | Visitor tracking happens through public/widget paths; gating with a workspace-only middleware would either deny anonymous visitors outright or silently let them through. Needs a dedicated widget-aware limit pass. |
| `server/routes/callInvitations.ts` POST `/` | composed via `loadEffectiveCallEntitlements` | **GATED.** Channel-scoped (`voice_enabled` / `video_enabled`). Denial returns `403 plan_forbidden`; cancel/get/list ungated. |
| `server/routes/calls.ts` POST `/create` | `eff.voice_enabled` / `eff.video_enabled` (split by `call_type`) | **GATED (Phase: Operator Call Route Split + Selective Gating — Strict Mixed-Handler Pass).** Pure operator new-action boundary. Branch-by-branch via the canonical composer: `audio` → `voice_video.voice`, `video` → `voice_video.video`. Composer runs before provider resolution and the `call_sessions` insert. Cleanup / lifecycle branches in the same router (`/:id/{accept,reject,hangup,end,token}`, `GET /:id/state`) remain ungated. |
| `server/routes/calls.ts` POST `/:id/invite` | `eff.voice_enabled` / `eff.video_enabled` | DEFERRED — audited (Phase: Participant / Continuity Pass). Single undifferentiated handler: inserts `call_participants`, sets state to `ringing`, and emits the visitor `call:incoming` envelope. The same path is used for **new optional participant adds** AND for **re-ring / recovery / rejoin** of an in-flight participant — no body field, schema flag, or branch separates the two. Deny-on-create / allow-on-continuity therefore forbids gating until a participant-class signal exists (e.g. explicit `reason: 'new'\|'reissue'` or `call_participants` idempotency contract). No code change this phase. |
| `server/routes/calls.ts` POST `/:id/recording/start` | `eff.recording_enabled` | **GATED (Phase: Call Route Enforcement Expansion — Strict Drain-Policy Pass).** Pure create boundary. `recording/stop` and call end/hangup remain ungated so in-flight recordings always finalize. |
| `server/routes/callCenter.ts` POST `/calls/:id/recording/start` | `eff.recording_enabled` | **GATED (same phase).** Operator-side mirror of the above; same composer, same denial shape. `/recording/stop` and `/recording/status` ungated. |
| `server/routes/callInvitations.ts` cancel/get/list, `widgetCallInvitations.ts`, `callbacks.ts`, `widgetCallbacks.ts` | composer exists | DO NOT GATE — read/cancel/cleanup must survive plan downgrade. |
| `server/routes/callWidget.ts` POST `/calls/request` | `eff.visitor_voice_enabled` / `eff.visitor_video_enabled` | **GATED (Phase: Call Public/Queue/Callback Route Enforcement — Strict Visitor-Safe Pass).** Pure visitor new-call boundary. Composer check runs before provider resolution and DB inserts; denial returns `{ error: "plan_forbidden", capability: "voice"\|"video", upgrade_required: true }`. |
| `server/routes/callWidget.ts` POST `/callbacks/request` | `eff.callbacks_enabled` | **GATED (same phase).** Visitor new-callback boundary; same denial shape with `capability: "call_callbacks"`. |
| `server/routes/widgetCallbacks.ts` POST `/request` | `eff.callbacks_enabled` | **GATED (same phase).** Same surface mounted under the unified widget router; `GET /status` remains ungated for visitor cleanup/cooldown UI. |
| `server/routes/widget.ts` POST `/call-queue/enqueue` | `eff.queue_enabled` (precedence) → else `audio` → `eff.visitor_voice_enabled`, `video` → `eff.visitor_video_enabled` | **GATED (Phase: Visitor Queue Denial Policy + call-queue/enqueue Selective Gating — Strict Single-Surface Pass).** Visitor-public new-action boundary. Canonical-composer check runs **before** `enqueueCall`, so no `call_queue_entries` insert / reservation occurs on plan denial. `plan_forbidden` (403) is strictly distinct from runtime queue/business-state denials emitted inside `enqueueCall` (`queue_disabled` / `voice_disabled` / `video_disabled` — workspace runtime toggles, surfaced as 409) and from `invalid_body` (400). Gate logic isolated in `server/services/calls/queueEntitlementGate.ts` (no second composer, no new capability key). Status/cancel surfaces (`POST /call-queue/:entryId/cancel`, `GET /call-channels`) remain ungated. |
| `server/routes/callQueue.ts` (offer/accept) | composed call entitlements | DEFERRED — operate on already-existing queue entries; gating would strand in-flight queue work. Needs per-surface drain decision before gating. |
| `server/routes/callAvailability.ts`, `workspaceCalls.ts` | n/a | DO NOT GATE — visibility/configuration screens needed during downgrade management. |
| `server/routes/cannedResponses.ts` | `requireFeature('automation')` | "Canned responses" and the `automation` feature are not the same concept; gating them under `automation` would over-scope. |
| `server/routes/email.ts` (`POST /send`) | `requireChannel('email')` | **RESOLVED, then retired.** The split (Phase: Email Surface Split + Channel Gating) kept `POST /api/email/send` un-gated and added a gated `POST /api/email/send-channel` with an in-process `sendChannelEmail.ts`. On 2026-10-29 both routes were retired (410 `ARBITRARY_EMAIL_RELAY_RETIRED`: each sent mail its caller composed From the platform's address) and `sendChannelEmail.ts` was removed. Platform mail is sent in-process by the server for what happened; channel mail goes through the workspace's own mailbox (`/api/email-inbox`, module `email_inbox`). See `EMAIL_SURFACE_SPLIT.md`. |
| `server/routes/storage.ts`, `server/routes/widgetAttachments.ts` | `requireLimit('storage_gb', …)` | No usage helper currently aggregates total stored bytes per workspace. `requireLimit` fails closed when usage cannot be determined — wiring it without that helper would deny every upload. |
| `server/routes/aiAgent.ts` — settings / platform-settings / sources / data-sources / runs / runs/:id/inspect / qna CRUD / knowledge-index (rebuild, status, sync-source, chunks, rebuild-source) / files (upload, list, limits, reindex, pause, resume, preview, logs, delete) / topics / workflows / message-triggers / tools / tool-servers / test-cases / test-runs / test-summary / suggested-test-cases / regression-* / guidance / routing / learning-candidates (list, patch, approve, reject, convert-*) / operator-assist analytics / overview / debug | `requireModule('ai_assistant')` | **Audited (AI Agent route audit + selective gating).** These are read/status/admin/config/finalize surfaces, or operate on already-created rows/jobs/runs. Many are reached by global admins and operational tooling, several have explicit dev/admin bypass semantics (e.g. `operator/suggest-reply`). Blanket-gating would strand in-progress work or break admin tooling — kept admin-safe. Only the two pure new-action generators above were promoted in this phase. |
| `server/routes/aiKb.ts` — generated/accept|publish, jobs/:id | (none) | These act on already-created jobs whose creation is gated. Re-gating consumption of a paid result would block users from finalising work they already paid for. |

## 4. Do not gate

These are correct as-is and must stay reachable regardless of plan state.

- All `server/routes/admin*.ts` — Super Admin surfaces.
- `server/routes/health.ts` — operational/liveness.
- `server/routes/auth.ts`, `auth-email.ts` — authentication must always work.
- `server/routes/billing.ts`, `plans.ts` — these endpoints _provide_ the
  state that gating depends on; gating them creates a deadlock.
- `server/routes/account.ts`, `privacy.ts` — user-data rights endpoints.
- `server/routes/livekitWebhook.ts` — provider webhook (signature-auth).
- `server/routes/widgetIdentity.ts`, `widgetDepartments.ts`, public widget
  bootstrap surfaces — access controlled by signed widget tokens / CORS,
  not by plan; gating breaks public widget loading.
- `server/routes/cdn.ts`, `mapGeo.ts` — infra utilities.
- `server/routes/realtimeControl.ts` — operational realtime control plane.

## 5. Risks if gating were added blindly

- Locking out free-plan workspaces from features that are intended to be free.
- Breaking widget bootstrap or call flows on workspaces not yet migrated to a
  plan with the corresponding module enabled.
- Creating circular dependencies between billing and gating.
- Failing-closed on routes whose `currentUsageFn` is not yet implemented (the
  middleware denies when usage cannot be determined).

## 6. Current numeric-limit rollout state

Per-limit truth lives in the dedicated policy docs. This table is the
quick index — it must agree with those docs and with the code.

| Limit key                | Status     | Gated surfaces                                                                                                                          | Policy doc                                  |
|--------------------------|------------|-----------------------------------------------------------------------------------------------------------------------------------------|---------------------------------------------|
| `max_conversations`      | rolled out | `POST /api/widget/message` (creation branch), `POST /api/widget/offline-messages`, `POST /api/conversations/start-from-visitor`         | `CONVERSATION_LIMIT_POLICY.md`              |
| `max_visitors`           | rolled out | `POST /api/visitors/track` (true-new-this-month insert), `POST /api/widget` `/track` (true-new-this-month insert)                       | `VISITOR_LIMIT_POLICY.md`                   |
| `storage_gb`             | rolled out | `POST /api/storage/upload`, `POST /api/conversation-attachments/:id/upload`, `POST /api/widget/attachments/:id/upload`                  | `STORAGE_LIMIT_POLICY.md` + counter arch    |
| `ai_kb_jobs_per_month`   | rolled out | `POST /api/ai-kb/jobs` (route-local Super Admin bypass kept explicit)                                                                   | `PLAN_LIMIT_ALIGNMENT.md`                   |
| `ai_credits_per_month`   | superseded | The AI billing wallet charges AI work; `POST /api/ai/complete` and the `deduct_ai_credits` callers were removed. `requireLimit` is intentionally NOT layered on top. | `AI_CREDITS_POLICY.md`                      |

Counters are written by a single canonical producer per metric (DB
trigger or atomic RPC). The application MUST NOT write
`workspace_usage_counters.*` directly outside the Super Admin "usage
adjust" route — enforced by a CI invariant test in
`src/test/billing/singleWriterInvariants.test.ts`.

Capability-registry, resolver, and middleware contracts remain
unchanged across rollouts. No global admin short-circuit was added to
`requireLimit`; bypasses (where they exist) are explicit and route-local.

## 7. Recommended follow-up

1. ~~Decide whether `email.ts` should split into two endpoints~~ — **done.**
   See `EMAIL_SURFACE_SPLIT.md`.
2. Plan a coordinated `voice_video` rollout: backfill `voice_video=true`
   on plans that should have it, then gate the call routes in one pass.
3. Run `GET /api/plans/admin/diagnostics` periodically to surface drift
   between `CAPABILITY_REGISTRY`, `USAGE_BACKED_LIMIT_KEYS`, and
   `billing_plans.limits`.
4. Per-limit deferred items (e.g. AI-intro internal helper for
   `max_conversations`, `callWidget.ts` ensure-session for
   `max_visitors`, operator-assist credit wiring) — see the per-limit
   policy docs.
5. **Contacts (final state).** Contacts is plan-modeled (`contacts`
   module + `contact_import` / `contact_export` / `contact_tags` /
   `contact_notes` / `bulk_contact_actions` features) and `max_contacts`
   is promoted and enforced through the canonical TypeScript stack at
   `POST /api/contacts` and `POST /api/contacts/bulk`
   (`requireLimit('max_contacts', usageFnForLimit('max_contacts'))`).
   `resolveMaxContacts` lives in `usageResolvers.ts`; the route helper
   is `server/services/billing/contactsLimit.ts`. Bypass is closed:
   `INSERT ON public.contacts` and `EXECUTE ON create_contact /
   bulk_create_contacts` are revoked from `authenticated`. No SQL-side
   entitlement composer was introduced. Update / delete / tag / note
   flows remain direct PostgREST and are intentionally out of scope.
   Counting model and bulk all-or-nothing semantics are recorded in
   `docs/CONTACTS_LIMIT_POLICY.md`.

---

## Workspace-Level Limit Overrides — Cross-cutting pass (2026-06-21)

Closed the long-standing gap where usage-backed numeric limits were
plan-only. New canonical resolution path:

```
workspace_limit_overrides[ws][key]  →  billing_plans.limits[key]  →  registry.default
```

**Implementation:** `public.check_workspace_entitlement` (the single
RPC every TypeScript enforcement consumer reaches via
`checkEntitlementFromDB`) now consults `public.workspace_limit_overrides`
before the plan JSONB. Because every usage-backed limit consumer
already routes through `requireLimit(...)` → `checkEntitlementFromDB`
→ this RPC, override support is automatic for:

- `max_conversations`
- `max_visitors`
- `storage_gb`
- `ai_kb_jobs_per_month`
- `ai_credits_per_month` (also via `deduct_ai_credits`, which itself
  calls `check_workspace_entitlement`)
- `max_contacts`

The `-1` unlimited sentinel and all fail-closed branches are preserved.
The diagnostics endpoint `GET /api/plans/workspace/:id/effective` now
stamps `source: 'override' | 'plan' | 'default'` on every limit and
reads the same overrides table — diagnostics, effective-state, and
enforcement therefore agree by construction.

Admin surface (additive, no rename): `POST /api/plans/admin/overrides/limit`,
`DELETE /api/plans/admin/overrides/limit/:id`, and the existing
`GET /api/plans/admin/overrides/:workspaceId` now also returns `limits`.
Registry guardrails: only keys with `type === 'limit'` and
`workspaceOverridable !== false` are accepted.

See [USAGE_LIMIT_OVERRIDE_MODEL.md](./USAGE_LIMIT_OVERRIDE_MODEL.md).

## Super Admin Limit Override UI Completion (operability pass)

The Plans admin Workspace Console now exposes set / update / clear
controls for every registry-declared limit on a per-workspace basis.
The UI consumes the canonical helpers `setWorkspaceLimitOverride` and
`deleteWorkspaceLimitOverride`, and reloads the effective payload after
each mutation. No new backend rollout, route, capability key, or
schema rename was introduced. Module/channel/feature overrides retain
their existing interaction pattern; the limit row reuses the same
source-badge + Clear affordance for visual parity.

## Customer-Facing Usage / Plan Visibility (product completion pass)

`/app/billing` now ships a default **Plan & Usage** tab
(`src/components/billing/PlanUsagePanel.tsx`) that renders the
canonical `/api/plans/workspace/:id/effective` payload plus the
registry catalog. Workspace owners can see plan name, every
`userVisible` limit's effective value and source, current usage from
the canonical counter columns where available, modules, channels and
features. `-1` renders as `Unlimited`. Limits without a canonical
customer-payload counter render a "not tracked in this view" notice
rather than fabricated `0 / N` math. Super Admin override mutation
controls remain exclusive to `PlansPage.tsx`. No enforcement boundary,
capability key, route, env, or schema changed. See
`docs/CUSTOMER_USAGE_VISIBILITY.md`.

## Final triage matrix cross-reference (2026-06-22)

Every "ambiguous — deferred" route in §3 and every "do not gate"
entry in §4 is mirrored in `docs/DEFERRED_BACKLOG_MATRIX.md` §2.3
with an explicit bucket (D architecture/resolver work, E permanent,
or F too risky/ambiguous) and an unblock criterion where applicable.
The matrix is the single index over all preserved/deferred items
across the plans system; this doc remains the authoritative
per-route source of truth.

## Call-Side Policy Backlog Resolution (2026-06-22, single-decision pass)

Audit-only pass. No route was newly gated. The remaining call-side
backlog (`/api/calls/:id/invite`, `call-queue offer/accept`,
`call-center assign/transfer`, and the three numeric call limits) was
re-classified against repository truth:

- **`/api/calls/:id/invite`** — still a single undifferentiated
  handler covering both new participant adds and re-ring / reissue.
  Cannot be gated safely without a route-level participant-class
  signal. Strict defer.
- **`call-queue offer/accept`** and **`call-center assign/transfer`**
  — operate on already-existing rows / sessions. Need a queue/session
  drain decision before any gating. Strict defer.
- **`max_concurrent_calls` / `max_call_minutes_per_month` /
  `recording_retention_days`** — no resolver, no counter, no
  retention worker. Activation would be fake. Strict defer.

See `docs/CALL_ENTITLEMENT_COMPOSITION.md` §"Phase: Call-Side Policy
Backlog Resolution" for the full classification and the rationale for
choosing outcome **B — NO SAFE ROLLOUT** in this pass.

### June 2026 update — `/api/calls/:id/invite` is now selectively gated

- **`/api/calls/:id/invite`** — route-shape split landed. The handler
  now accepts an optional `reason: 'new' | 'reissue'` discriminator.
  Only `reason: 'new'` is plan-gated (audio → `eff.voice_enabled`,
  video → `eff.video_enabled`). `reason: 'reissue'` and legacy callers
  (no `reason`) default to continuity-safe and remain reachable so
  in-flight sessions are never stranded. See
  `docs/CALL_ENTITLEMENT_COMPOSITION.md` §"June 2026 — `POST /api/calls/:id/invite`
  Route-Shape Split + Selective Gating".

The other items in the previous deferral list (`call-queue offer/accept`,
`call-center assign/transfer`, numeric call limits) remain deferred for
the same reasons.

## June 2026 — Queue Offer / Accept (No-Rollout Pass)

Audited `POST /api/call-queue/:workspaceId/:entryId/offer` and
`POST /api/call-queue/:workspaceId/:entryId/accept`
(`server/routes/callQueue.ts`). Both operate exclusively on
already-existing queue rows: `offer` advances `waiting → offered`,
`accept` advances `offered → accepted`. Neither contains a new-action
branch; row creation is owned by the already-gated visitor enqueue
boundary.

Per deny-on-create / allow-on-continuity, both routes stay ungated.
Gating either would strand in-flight queue work on plan downgrade. No
code, schema, capability key, or middleware contract was changed. See
`docs/CALL_ENTITLEMENT_COMPOSITION.md` §"Queue Offer / Accept Drain
Policy". Next remaining call-side backlog item: call-center `assign` /
`transfer`. Numeric call limits remain blocked on missing usage
resolvers.

### June 2026 — Call-Center Assign / Transfer single-surface audit

Audit-only pass of `POST /api/call-center/calls/:id/assign` and
`POST /api/call-center/calls/:id/transfer`. Route-truth inspection of
`server/routes/callCenter.ts` and `server/services/callCenter/routing.ts`
confirms both handlers operate exclusively on already-existing
`call_sessions` rows (resolved via `getStandaloneCallCenterSession`);
`transfer` additionally hard-requires `active|ringing|connecting|
pending` state. Neither admits net-new chargeable work, neither starts
a new media leg, neither enqueues. Both are continuity/routing.

**Outcome: no rollout.** Gating either route would strand live calls
on plan downgrade and violate deny-on-create / allow-on-continuity.
No code, schema, capability key, or middleware contract changed. See
`docs/CALL_ENTITLEMENT_COMPOSITION.md` §"Call-Center Assign / Transfer
Drain Policy". After this pass, the only remaining non-numeric call
backlog item is closed; remaining work is numeric call limits, still
blocked on missing usage resolvers.

### June 2026 — Numeric Call Limits Feasibility Pass

Strict audit-only pass on `max_concurrent_calls`,
`max_call_minutes_per_month`, and `recording_retention_days`.
**Outcome: no rollout for any of the three.** Each is blocked on a
distinct prerequisite (product policy, settle-time counter, or
retention janitor). Full per-limit feasibility, semantics, counting
models, enforcement boundaries, and unblock paths are documented in
`docs/CALL_NUMERIC_LIMITS.md`. No registry key was added, no resolver
was added, no route or middleware changed. `capabilityRegistry.ts`
and `usageResolvers.ts` remain unchanged.

### June 2026 — `max_concurrent_calls` Precedence Resolution Pass

Single-key follow-up. **Outcome: no rollout.** Precedence rule
itself is easy and now locked
(`min(plan, platform_admin)`; `-1`/`null` skipped; canonical
active-state set; single enforcement path at `/api/calls/create`
plus `/api/widget/calls/request` through the canonical resolver
chain). Blocker is not precedence but counting-model semantics: the
existing widget enforcement counts a strictly narrower row set
(`entry_source='call_widget'`, states
`('active','ringing','connecting')`) than the canonical
`idx_call_sessions_state_active` definition
(`('pending','ringing','connecting','active')`, all entry sources).
Activating now would either silently widen the shipped admin knob
or leave two competing concurrency rules in place — both violate
phase rules. Full rationale in `docs/CALL_NUMERIC_LIMITS.md`. No
registry key, resolver, route, middleware, env, or schema changed.

---

## June 2026 — Widget Concurrency Counting-Model Migration (Defer)

Scope: migrate widget `POST /api/widget/calls/create` concurrency
check to the canonical active-session counting model.

**Outcome: no runtime change.** The live widget check counts only
`entry_source = 'call_widget'` sessions in states
`active|ringing|connecting` and compares against the **widget
knob** (`platform_call_center_settings.max_concurrent_calls_per_workspace`),
not the plan key `max_concurrent_calls`. Widening that query to the
canonical model (all entry sources, plus `pending`) would silently
tighten live tenants and re-scope the widget knob's documented
semantics.

Locked migration policy: **dual-knob, additive**. Keep the
widget-scoped query unchanged; add a second canonical
`countActiveCallSessions(workspace_id)` check gated by the plan
key, applied at both `POST /api/calls/create` and
`POST /api/widget/calls/create`. Precedence
`effective = min(plan, platform)` operates only on the canonical
count.

Full audit, behavioral delta, and unblock checklist in
`docs/CALL_NUMERIC_LIMITS.md` — "June 2026 — Widget Concurrency
Counting-Model Migration Pass".

Next phase: "`max_concurrent_calls` Dual-Knob Activation".

---

### June 2026 — `max_concurrent_calls` Dual-Knob Activation (LIVE)

`max_concurrent_calls` moves from DEFERRED to LIVE under the locked
dual-knob additive model.

- **Resolver:** `resolveMaxConcurrentCalls` in
  `server/services/billing/usageResolvers.ts` (canonical active-set
  count, all entry sources). Registered in `RESOLVERS`.
- **Registry:** `max_concurrent_calls` added (`type: 'limit'`,
  `defaultValue: -1`, group `calls`) and listed in
  `USAGE_BACKED_LIMIT_KEYS`.
- **Enforcement helper:**
  `server/services/calls/concurrencyLimit.ts#checkPlanConcurrencyCeiling`
  (single primitive used by both create boundaries).
- **Consumer 1:** `POST /api/calls/create` (operator) —
  `server/routes/calls.ts`. Runs after the call-type composer
  gate; pre-insert; pre-provider-resolution.
- **Consumer 2:** `POST /api/widget/calls/request` (visitor) —
  `server/routes/callWidget.ts`. Runs immediately after the
  existing widget-scoped concurrency check (which is unchanged);
  pre-insert.
- **Widget knob:** unchanged (`entry_source = 'call_widget'` count
  + `429 limit_reached/kind=concurrent` shape). Distinct from the
  plan denial shape.
- **Activation migration:** seeds `max_concurrent_calls = -1` on
  every existing plan to preserve current behavior.

Backlog after this pass:
- `max_call_minutes_per_month` — still deferred (no
  monthly-aggregation counter).
- `recording_retention_days` — still deferred (no janitor).

---

### June 2026 — `max_call_minutes_per_month` Audit (no rollout)

Strict single-limit audit; outcome = **honest defer**. No runtime
change. Blockers (all concurrent — any one alone is enough to
defer):

1. `workspace_usage_counters` has no `call_minutes_used` column.
2. `endSession.ts` does not increment any monthly call counter.
3. `call_sessions.duration_seconds` is anchored on the earliest
   of `connected_at → started_at → created_at`, so it includes
   non-connected time and cannot be reused as a billable signal.
4. `connected_at` is only proven to be written on one accept
   path (`server/routes/callCenter.ts` L597–605); a billable
   policy gated on `connected_at IS NOT NULL` requires uniform
   writer coverage across every entry path first.
5. Create-time enforcement against a monthly cap is intrinsically
   approximate (in-flight calls may exceed cap); this product
   policy must be stated explicitly before shipping.

Billable policy + canonical aggregation model + enforcement
boundary are LOCKED in `docs/CALL_NUMERIC_LIMITS.md` so that the
future activation pass has no remaining policy debate. This audit
pass is documentation-only; no registry, resolver, route, schema,
or test change.

Backlog after this pass: same as before — `max_call_minutes_per_month`
and `recording_retention_days` both remain deferred.

---

## June 2026 — `max_call_minutes_per_month` foundation

- Counter column `workspace_usage_counters.call_minutes_used` added.
- Sole writer is DB trigger `tg_call_sessions_bill_minutes` (idempotent on state→ended transition; skips non-connected outcomes).
- Resolver `resolveMaxCallMinutesPerMonth` registered; usage is now readable via `resolveUsage('max_call_minutes_per_month')`.
- Create-time enforcement gate is **NOT** wired. Activation blocked on uniform `connected_at` coverage across all accept-equivalent paths (currently only operator accept writes it; `livekitWebhook room_started` does not backfill).
- `recording_retention_days`: still deferred (no janitor).

---

## Phase Update — max_call_minutes_per_month: FINAL ACTIVATION (live)

**Status:** LIVE. Enforced at create-time.

**connected_at coverage audit (complete):**
- Producers that transition `call_sessions` into a billable lifecycle state:
  1. `server/routes/callCenter.ts` operator accept — writes `connected_at` idempotently (already correct).
  2. `server/routes/livekitWebhook.ts` `room_started` — NOW backfills `connected_at` when missing (this phase).
  3. No other writer sets `state='active'` on `call_sessions`.
- Result: every path that can produce a billable call now guarantees `connected_at`.

**connected_at write policy (locked):**
- Preferred early writer: operator accept route.
- Backfill writer: `livekitWebhook` `room_started`, only when `connected_at IS NULL` (never overwrites).
- Never written by `endSession` / `room_finished` / hangup paths — a call that never connected stays non-billable, by design.
- Trigger `tg_call_sessions_bill_minutes` remains the sole monthly-usage writer.

**Enforcement boundaries (every route that starts a new call):**
- `POST /api/calls/create` (operator) — `checkPlanMonthlyMinutesCeiling` after concurrency check, before provider/DB insert.
- `POST /api/call-invitations` (operator, since 2026-12) — same helper, after the concurrency check: it is how every app and the panel start a chat call, so an invitation is a new call.
- `POST /api/team-calls` (colleague calls) — same helper, answered as `422 limit_reached` (docs/operations/TEAM_CALLS.md).
- `POST /api/widget/calls/request` (visitor) — same helper, same ordering relative to the widget knob + plan concurrency.
- The rest keep going (continuity over deny-mid-flight): queue and accept paths, a new invite to a call in progress, and the visitor's join of an invitation already sent (it lives ten minutes at most), so a call can pass the cap only by those already under way.

**Denial contract:**
```
HTTP 429 { error: 'plan_limit_reached', capability: 'max_call_minutes_per_month', limit, used, plan, upgrade_required: true }
HTTP 403 { error: 'plan_forbidden',     capability: 'max_call_minutes_per_month', plan, upgrade_required: true }
HTTP 503 { error: 'usage_unavailable',  capability: 'max_call_minutes_per_month', ... }   // fail-closed: the plan or the count could not be read (403 at the visitor widget boundary)
```

**Near-threshold behavior:** gate is `used >= limit` at create time. In-flight calls that settle after their own create-gate may push the total slightly past the cap; the next create attempt is then denied. No mid-call termination.

**Backward compatibility:**
- Plans backfilled to `max_call_minutes_per_month = -1` (unlimited) in the foundation migration — no existing tenant is silently denied.
- `connected_at` backfill in `room_started` is additive and idempotent; pre-existing rows with `connected_at` already set are untouched.

**Still deferred:** `recording_retention_days` (requires janitor/retention architecture; not in scope).

---

## Phase Update — recording_retention_days: LIVE

**Status:** LIVE. Sole enforcement path:
`server/services/recordings/retentionJanitor.ts`.

**Architecture (see docs/CALL_RECORDING_RETENTION.md for full detail):**
- Registry: `recording_retention_days` (limit, days, defaultValue `-1`, workspaceOverridable).
- Resolver: `resolveEffectiveRecordingRetentionDays` — workspace/plan override → `check_workspace_entitlement` → control-plane `retention_default_days` (30) → fallback 30.
- Stamper: `retention_expires_at = created_at + effective_days` written once on insert in `livekitWebhook.ts:egress_started`. `-1` → NULL (never expires).
- Janitor: 30-minute in-process sweep, batch 100, uses `idx_call_recordings_retention`. Storage object deleted first via `deleteFile(workspace_id, storage_path)`; row deleted only on success (or "not found"). `legal_hold = true` rows are never selected.

**Backward-compat safeguards:**
- Existing rows have `retention_expires_at = NULL` → janitor never touches them.
- Registry default `-1` means plans without the key keep retaining recordings indefinitely.
- Per-row retention is locked at creation; later plan changes do NOT re-stamp.

**Remaining backlog after this pass:** none for the numeric call-limit track. `recording_retention_days` was the last item.
