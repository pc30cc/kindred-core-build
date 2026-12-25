# Visitor widget, phases P1 to P8: progress record

The brief is `docs/visitor-widget/BRIEF.md`. This file is what a new session
reads first: what is done, what was decided, what comes next. Reports to the
owner are in Persian.

- Base: `1608381a590d9ae8c8384aa5cf8c31f163699833` (the brief's own reference;
  clean tree). Branch: `claude/gracious-noether-krb21r`.
- Live systems, prices, real accounts, real messages: never touched by this
  work. The brief forbids pushing: commits are local until the owner says so.

## Resume here

1. `git status`, `git log --oneline 1608381a..HEAD`, then the phase table.
2. Continue with the first phase that is not "done"; its document in
   `docs/visitor-widget/` holds its contract, evidence and open points.

| Phase | State | Commit(s) | Evidence |
| --- | --- | --- | --- |
| Audit | done | first commit | "What existed" below |
| P1 First impression | not started | | |
| P2 Languages, translation | not started | | |
| P3 Flows, forms, consent | not started | | |
| P4 Storefront | not started | | |
| P5 Tickets | not started | | |
| P6 Menu, window, PDF, close | not started | | |
| P7 Calls, screen share | not started | | |
| P8 Integration, handoff | not started | | |

## Local environment (what a fresh container needs)

- Node 24 (`export PATH=/opt/node24/bin:$PATH`), `npm ci` in the root only.
  Never `npm ci` in `server/`: a second `@supabase/supabase-js` there escapes
  the tests' mocks (200 false failures) and breaks the server typecheck. CI
  does not install it either.
- `apt-get install postgresql-16-pgvector`, `pg_ctlcluster 16 main start`,
  password `postgres`, databases `app` and `billing`. The `*.pg.test.ts`
  suites need `TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/app`
  and `--no-file-parallelism`; without it they skip, which is no proof.
- PostgREST 14.5 in `/tmp/postgrest-bin` (ci.yml has the command).
- Browsers: Chromium only in the container.
- Disposable stores: WordPress, WooCommerce and OpenCart come from their GitHub
  releases; wordpress.org is not reachable.

## Rules every phase follows

1. Every new capability is off by default, and with all of them off
   `/api/widget/config` is byte for byte what it was, for all six templates.
2. No budget raised. A new lazy module gets a budget line of its own
   (`src/test/widget/templateRules.test.ts`) and is requested on intent only.
   `presentation-t1.js`, `presentation-t2.js`, `runtime-ext.js` and the call
   widget's `runtime.js` are full: put nothing in them.
3. A plan key the widget checks is listed in `WIDGET_CAPABILITY_KEYS`
   (`server/services/widget/entitlements.ts`), or its gate never denies. A
   billable, mutating or privacy action is checked again on the server, fresh,
   and fails closed.
4. `metadata` of a message is filtered for visitors by a denylist
   (`server/services/realtime/publish.ts`): every new key reaches the visitor
   unless it is named there. Nothing private goes in it.
5. Migrations: one number per phase (below), additive, idempotent, RLS with
   `service_role` only, the table named in one purge list of 331, the types in
   `src/integrations/supabase/types.ts`. The code answers without the
   migration too, by withholding the feature. No `supabase/migrations` twin
   (that pairing ended at 249).
6. Three languages for every panel text (en, fa, tr); plain Persian.
7. A rich message always carries readable text in `body`, so older widgets,
   the phone apps and mail show something useful.

Migration numbers: P1 448, P2 449, P3 450, P4 451, P5 452, P6 453, P7 454.

## Decisions (safe defaults; the owner may change each)

| # | Decision | Why |
| --- | --- | --- |
| D1 | Commits stay local; patches are handed over instead of a push | the brief, section 01 |
| D2 | Every new plan key is off until the Super Admin turns it on per plan | the brief: plans and prices stay |
| D3 | `default`/`intl` get new actions through Core and lazy modules, never `runtime-ext.js` | keeps their payload |
| D4 | WebYar's visitors stay on Persian only; other languages need an explicit Super Admin list | EDITIONS.md |
| D5 | The operator's translated reply is the canonical message; the original sits in a server-only table | mail, transcript, AI history and old widgets read `body` |
| D6 | A flow step before it needs a person lives on its own run, not in a conversation | browsing costs no chat quota |
| D7 | A cart is changed only by the store's own plugin on the shop's origin, after a click | the brief, P4 |
| D8 | A ticket is one row linked to one ordinary conversation | one inbox, one set of counters |
| D9 | `VISITOR_EMAIL_FEATURES_ENABLED` stays `false` | the brief, P6 |
| D10 | A call that records cannot share a screen | LiveKit's room recording cannot leave a track out |

## What existed at the base (audit summary)

| Capability | Before | Templates |
| --- | --- | --- |
| Topic chips | existed | t2 home and thread, t1 empty thread |
| Example questions, order row, reactions, instant answers | existed | t2 |
| Stepped pre-chat, queue place | existed | t1 |
| Rating after a chat | existed | all six |
| Help link with no article behind it | defect | t1, t2 |
| Failed help load shown as "no articles" | defect | all |
| Home cards, presets, reply estimate | missing | |
| Visitor languages beyond en, fa, tr; selector in the chat | missing | |
| Message translation | missing | |
| Guided flows, custom form fields, consent records | missing | |
| Consent check of smart events on the server | missing (client only) | |
| Order card | existed | t2; text elsewhere |
| Product card, cart, coupon | missing (product data backend-only) | |
| Visitor ticket | missing; leave-a-message exists | |
| Chat menu | existed (history, sound, transcript) | t1, t2 |
| End chat, separate window, PDF, tab sync | missing | |
| Transcript by mail | configured off by the owner | t1, t2 |
| Reply notice after five minutes | existed, `not_queued` and `outbox_unavailable` already apart | all |
| Voice, video, callback from the chat | missing (in the call widget only) | |
| Screen share | missing; call tokens did not limit what may be published | |
