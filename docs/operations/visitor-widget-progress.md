# Visitor widget, phases P1 to P8: progress record

The brief is `docs/visitor-widget/BRIEF.md`. This file is what a new session
reads first: what is done, what was decided, what comes next. Reports to the
owner are in Persian.

- Base: `1608381a590d9ae8c8384aa5cf8c31f163699833` (the brief's own reference;
  clean tree). Branch: `claude/gracious-noether-krb21r`.
- Live systems, prices, real accounts, real messages: never touched by this
  work. The brief forbids pushing: commits are local until the owner says so.

## Resume here

0. The owner's decisions of 2026-12-25 are in
   `docs/visitor-widget/OWNER_DECISIONS.md`: binding, and they win over the brief.

1. `git status`, `git log --oneline 1608381a..HEAD`, then the phase table.
2. Continue with the first phase that is not "done"; its document in
   `docs/visitor-widget/` holds its contract, evidence and open points.

| Phase | State | Commit(s) | Evidence |
| --- | --- | --- | --- |
| Audit | done | first commit | "What existed" below |
| P1 First impression | done locally, reviewed, not deployed | "Visitor widget P1" | "P1: state" below; `docs/visitor-widget/P1.md` |
| P2A Languages | done locally, reviewed, not deployed | "Visitor widget P2A" | "P2A: state" below; `docs/visitor-widget/P2A.md` |
| P2B Translation | done locally, reviewed, not deployed | "Visitor widget P2B" | "P2B: state" below; `docs/visitor-widget/P2B.md` |
| P2C Decisions on P1/P2A, quality | done locally, reviewed, not deployed | "Visitor widget P2C" | "P2C: state" below; `docs/visitor-widget/P2C.md` |
| P2D Workspace content in several languages | done locally, reviewed, not deployed | "Visitor widget P2D" | "P2D: state" below; `docs/visitor-widget/P2D.md` |
| P2E Multilingual AI and visitor mail | built, integrated and reviewed locally (16 findings, all fixed), not deployed | "Visitor widget P2E" | "P2E: state" below; `docs/visitor-widget/P2E.md` |
| P3A Forms | done locally, reviewed twice (18 and 12 findings, all fixed), not deployed; the consent question taken out again (owner, 2026-12-26) | "Visitor widget P3A" | "P3A: state" below; `docs/visitor-widget/P3A.md` |
| P3B Flows | done locally, reviewed (13 findings, all fixed), not deployed | "Visitor widget P3B" | "P3B: guided flows" below; `docs/visitor-widget/P3B.md` |
| P4 Storefront | done locally, reviewed (12 findings, 10 without the repeats, all fixed), not deployed; the cart and WooCommerce prices on cards wait for the plugin releases | "Visitor widget P4" | "P4: shopping inside the chat" below; `docs/visitor-widget/P4.md` |
| P5 Tickets | built, integrated and reviewed locally (7 faults, all fixed), not deployed | "Visitor widget P5" | "P5: visitor tickets" below; `docs/visitor-widget/P5.md` |
| P6 Menu, window, PDF, close | built, integrated and reviewed locally (7 findings, all fixed), joined to P5, not deployed | "Visitor widget P6" | `docs/visitor-widget/P6.md`; `docs/visitor-widget/records/P6.md` |
| P7 Calls, screen share | built and tested locally, with a real LiveKit 1.8.4 too; reviewed (8 findings, all fixed); joined to P5 and P6; not deployed | "Visitor widget P7" | `docs/visitor-widget/P7.md`; `docs/visitor-widget/records/P7.md` |
| P8 Integration, handoff | documents, demo and help written; the faults found in P1 to P4 repaired locally; P5 to P7 and `origin/main` joined; Core cut into parts; the last review's findings repaired and the complete suites run on the final tree. Not pushed, not deployed | "Visitor widget P8" | "P8: repairs of P1 to P4" below; `docs/visitor-widget/EVIDENCE.md`, `ROLLOUT.md` |

## Decisions on the audits of the owner's message (P2C, P2D, P2E)

P2C
- Drop `usual`: no built-in unmeasured promise at all, no column and no control for it. An owner who wants a promise writes custom text (kept as today). t2's help button follows availability too.
- Booking follows the audit; the callback step is P7.
- Languages: preview is panel-only; all 17 new packs stay `review:"machine"`; the panel says so. Production lists unchanged.
- Apply every pack correction of the packs audit (wrong meanings first), then rerun the packs check and the layout matrix.
- Apply the four QA patches, and with language-lists.patch the `.filter(isPanelLocale)` change in BrandingPage.tsx in the same commit. Fix the four small display defects of the call center language settings and set assignment_mode='manual' in the queue-place spec. Look at the wrapped Russian/Ukrainian badge at 320 px.
- Layout matrix: 320 and 768 px on every PR; full matrix on path changes, weekly, by hand.
P2D
- Outdated published text keeps being served with a mark for the owner; a sentence to agree to and flows fall back to the original.
- One plan key `content_translation` for widget and help center, off by default. Server-rendered help pages/sitemap: later. A home card keeps one link. "Mark all as reviewed" exists, with one confirmation.
- askModel becomes one shared function, never a copy.
P2E
- The AI's visitor languages = today's plus (Published and chosen by the workspace); same rule on both brands.
- The understanding call is part of the turn's one billing run, only when the feature is on; no new price or allowance. Record its estimated cost for the owner's report.
- Fact check applies only when the feature is effective, so today's answers are untouched.
- No plan gets the key and no mail switch is turned on; both are in the owner's list.

Complete unit suite on a still tree after P2B: 28,903 passed, 0 failed, 2,171
skipped (the pg suites, run apart: 127 passed); typechecks clean.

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

## Test baseline at the base commit

Full `npx vitest run`: 27,845 passed, 0 failed, 2,122 skipped (the pg suites,
without a database). Both typechecks: exit 0. The pg suites with a database: 2,127 passed at first and 60
failed only because that cluster was `SQL_ASCII` with collation `C`; on a
`UTF8` / `C.UTF-8` cluster they pass. So any failure is a regression.

## Rules every phase follows

1. Every new capability is off by default, and with all of them off
   `/api/widget/config` is byte for byte what it was, for all six templates.
2. No budget raised. A new lazy module gets a budget line of its own
   (`src/test/widget/templateRules.test.ts`) and is requested on intent only.
   `presentation-t1.js`, `presentation-t2.js`, `runtime-ext.js` and the call
   widget's `runtime.js` are full: put nothing in them.
3. Every capability has its own plan switch (owner's decision 13; the rule and the
   list: `docs/visitor-widget/PLAN_SWITCHES.md`; guard
   `src/test/plans/visitorWidgetPlanKeys.test.ts`). A plan key the widget checks
   is listed in `WIDGET_CAPABILITY_KEYS`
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

Migration numbers: P1 460, P2 461 (languages) and 461b (translation), P2C 461c, P2D 461d, P2E 461e, P3 462, P4 463, P5 464, P6 465, P7 466.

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
| D11 | A topic pressed on home sends its own words only; held back by a form, they wait above the visitor's draft | nothing unsent (a file, a quote) leaves by a click on something else |
| D12 | The reply estimate may hold the first page view 400 ms at most, and the last figures (up to a day old) are said while new ones are read | otherwise a quiet site's visitors never see it |
| D13 | A video's cover is a lazy picture over the player, never its `poster` | a poster is fetched at once and tells the other site the page's address |
| D14 | A save that names a deleted picture is refused, not stored broken | an older panel tab |
| D15 | While visitor languages are on, the language the widget speaks goes with each visitor message and stays on it (`metadata.ui_language`); the AI's fallback and the reply e-mail follow it when the region has it | a visitor who picked Turkish was answered and mailed in the browser's English |
| D16 | With no visitor languages set, the reply e-mail's language is as before, also where it differs from the widget's | nothing changes for existing workspaces |
| D17 | A bare `zh` after a Traditional Chinese tag is not read as Simplified | Chrome adds it by itself |
| D18 | A read of the team that failed is "nobody knows" for the widget's words and green dots, never "online"; sending, routing and the AI still go on as with the team there | the database client answers an error, it does not throw |
| D19 | An address field in the panel never cuts what is pasted; a too long one is refused with the limit named | a cut address is another valid address, and it was saved |
| D20 | A flow run starts without a conversation; the first step that needs a person, the AI, a form or typed text opens it through `ensure_active_conversation`, with one readable summary row (P3B) | browsing costs no chat quota |
| D21 | The flow editor is a list, usable by keyboard, without a canvas; a card's picture comes from the workspace's own storage only (P3B) | accessible by construction; no third-party request |
| D22 | **Withdrawn by the owner, 2026-12-26** (`OWNER_DECISIONS.md`, 12): the widget's own consent question, its modes and its region list. Nothing of it is in the tree | the owner wants no consent question |
| D23 | The retention row of 462 (form answers, 24 months) is seeded disabled, as 281's; neither the panel nor the documents promise automatic deletion. The part on consent records is withdrawn with D22 | migration 171's fence |
| D24 | Plan keys `visitor_flows` and `advanced_forms`, off everywhere. The part that gave every plan the consent question is withdrawn with D22 | the brief; the owner's decision 13 |
| D25 | Form and flow texts are translated through P2D's registry; a sentence somebody agrees to falls back to its original when the translation is outdated. The part on consent texts is withdrawn with D22 | nobody agrees to words that are no longer the original's |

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

## P1: state

Built and proven locally, not deployed. Contract: `docs/visitor-widget/P1.md`;
migration `460_widget_first_impression.sql` goes before the code. Everything
new is off: the plan key `widget_home_cards`, the reply estimate, the queue
place and the ready-made examples.

| Check | Where |
| --- | --- |
| Both editions, six templates, a full and an empty workspace, real server, database and storage, the panel's own snippet | `e2e/widgetFirstImpression.spec.ts` (24 tests; `E2E_FULL_STACK=1`, CI job `full-stack-e2e`) |
| AI on and off, a booking page given and missing, the demo content | `e2e/widgetDemo.spec.ts` (hermetic; the API is mocked) |
| `/config` unchanged with all of it off | `src/test/widget/configBaseline.test.ts` |
| Room left in every size budget | `node scripts/widget-budget-report.mjs` |
| Full `npx vitest run` after P1: 28,197 passed, 1 failed (a file edited during that run; it passes on its own), 2,130 skipped (pg) | 2026-12-25 |
| Each review fix fails its test when taken out | 14 mutations, one at a time, on 2026-12-25 |

Sizes (gzip; WebYar / RESPOK): `runtime-home.js` 999 of 2,000, `runtime-home.css`
811 of 1,500, `runtime-queue.js` 638 of 1,500. First open: `default` 30,906 /
`intl` 32,042, `t1` 36,190 / 38,223, `t2` 37,267 / 39,080, of 40,000. Tightest
room: the t2 renderer 55 / 207 bytes, the t1 renderer 399 / 478,
`runtime-ext.js` 630, the call widget's `runtime.js` 8 / 78.

Seen once and not explained: the full-stack spec's "Your place in the queue: 1"
did not appear within 10 seconds in one run (`intl`); the ten complete runs after
it passed. A failed read of the place used to end the asking; it is asked again
now, which may have been the cause (not proven).
`aiKbTailMigrationCompatibility.pg.test.ts` passes only on a database it has not
run on before; it is older than this work.

Questions for the owner, with the answers of 2026-12-25 and 2026-12-26 (`OWNER_DECISIONS.md`): keep "Typically
replies in a few minutes" where nothing is measured (no, decision 1; built in P2C); the topics t1 workspaces had
saved on their home (only when the workspace asks for it, decision 4). **Still open:** whether 20 conversations in
28 days are enough for an estimate; which plans get each switch (decisions 2 and 13: per plan, none is on); the
booking page of each brand (decision 3 says only that no address is written into the code); the owner's own long
reply-time line running under the close button in `default`/`intl` from 360 px up, as before (P2C repaired the
narrower screens and the pack languages).

## P2A: state

Twenty visitor languages for the chat and call widgets, built and proven
locally, not deployed. As built: `docs/visitor-widget/P2A.md`; migration
`461_widget_visitor_languages.sql` goes before the code. Off until the Super
Admin names languages (Widget settings → Widget templates → Visitor languages).

| Check | Where |
| --- | --- |
| 20 languages × six templates at 320 px, no control's words cut; one pack file on a first paint; a switch with a draft, a quote, a held send, a held upload and a call; what fails | `e2e/widgetLanguages.spec.ts` (hermetic, API mocked; about 2 minutes) |
| The call widget: every screen but the camera ones, 20 languages, both brands | `e2e/callWidgetLanguages.spec.ts` (hermetic; about 3 minutes) |
| Both editions on a real server, database and storage: not set up, the Super Admin's and the workspace's panel pages with the live preview, one visitor and one conversation across switches, a German visitor with a Turkish operator, taken back | `e2e/widgetLanguagesFullStack.spec.ts` (CI job `full-stack-e2e`) |
| `/config` unchanged with it off | `src/test/widget/configBaseline.test.ts` |
| Each review fix fails its test when taken out | 14 mutations, one at a time, 2026-12-25 |
| Packs complete and well formed | `node scripts/widget-packs.mjs check` |

Sizes (gzip; WebYar / RESPOK): the largest language file 7,274 of 9,000,
`runtime-lang.js` 1,389 of 2,000, `runtime-lang.css` 760 of 1,200. First open:
`default` 31,291 / `intl` 32,427, `t1` 36,595 / 38,648, `t2` 37,537 / 39,366, of
40,000. Tightest room: the t2 renderer 102 / 252 bytes, `runtime-ext.js` 613, the
call widget's `runtime.js` 81 / 156. No budget raised.

Questions for the owner, with the answers of 2026-12-25 (`OWNER_DECISIONS.md`): a workspace's own welcome, topics and
cards in other languages (yes, decision 6; built in P2D); the AI and the e-mails in them (yes, decision 8; built in
P2E); the three Turkish lines that were cut (repaired, decision 7; P2C). **Still open:** the 17 packs are written by
machine and unread by a native speaker (the panel says so), so which languages to publish, and who reads them first.

## P2B: state

Two-way translation of website conversations between a visitor and an operator,
built and proven locally with a fake AI provider, not deployed. As built:
`docs/visitor-widget/P2B.md`; migration `461b_message_translation.sql` goes
before the code. Off until a plan has `ai_message_translation` (Super Admin →
Plans → the plan → "AI Message Translation", module "AI Assistant" on) and an
operator turns it on in a conversation (Inbox → its header → "Translate").

| Check | Where |
| --- | --- |
| Both editions on a real server and database, the shipped widget in six templates, the panel at 1440, 390 and 320 px, the phone's thread | `e2e/messageTranslationFullStack.spec.ts` (CI job `full-stack-e2e`; about 2 minutes) |
| One counted use per try, both billing modes, failover, two sends at once, a crash in between | the four P2B `*.pg.test.ts` files (P2B.md §12) |
| Each review fix fails its test when taken out | 20 mutations, one at a time, 2026-12-25 |
| `/config` unchanged | `src/test/widget/configBaseline.test.ts` |

Sizes: the visitor's widget is unchanged (no file of `public/widget` or
`public/call-widget` touched). The panel's Inbox chunk is 194.86 kB (51.82 kB
gzip) with it; it has no budget.

Decided while reviewing (safe defaults): what a reply quotes is not translated;
a model's word that a text "is already in that language" counts only when it
also gave the same text back; replies and visitors' messages have separate
limits (120 each per member in 5 minutes); "Send original" after a translated
send without an answer is a message of its own.

Open questions for the owner: which plans get the key; a trial with the real
model on a test workspace before that.

## P2C: state

The owner's decisions 1 to 5, 7 and 9, built and proven locally, not deployed.
Contract and as built: `docs/visitor-widget/P2C.md` (§14: what differs);
migration `461c_widget_booking_language_preview.sql` goes before the code.

| Check (2026-12-26, final files, the pinned Chromium 153) | Result |
| --- | --- |
| Hermetic chat specs, `e2e/widget*.spec.ts` (the new `widgetHonestAnswers` in them) | 330 passed; the 43 full-stack ones skip there |
| Real server and database, both editions: `widgetFirstImpression`, `widgetLanguagesFullStack` | 29 + 14 passed |
| Call widget: behaviour, placement, languages | 121 passed |
| Both widgets in WebKitGTK (not Safari) | 16 passed |
| The full language matrix after the review's fixes | 10 passed, nothing cut off; print `bfcb5764efc6` |
| pg suites of the area (461, 461b, 461c, 460, 331, home cards, widget) | 215 passed (22 files) |

Existing widgets change on purpose: the default reply line, the call widget's
callback sentence, the presence check about once a minute, the header line
below 360 px, and the built-in sentences of the AI's hand-over and of the
messenger bots that promised a quick answer (en, fa, tr; an owner's own text stays). `/api/widget/config` with everything off is unchanged. No budget
raised; tightest: the t2 renderer, 81 bytes in WebYar's build (229 in RESPOK's), and the
call widget's `runtime.css`, 96.

After any change of a widget's words, stylesheet or template: run
`scripts/visitor-language-review.mjs`, then the full matrix with `--fit`
(P2C.md §8.2), or Super Admin says "not measured for this version".

Open for the owner: the booking page of each brand; which paid plans get the
home cards (`scripts/plan-home-cards.mts`, a dry run by default); the languages
to publish, still unread by native speakers; a look on a real iPhone.

## P2D: state

The workspace's own texts in several languages, by hand or with AI Translate,
built and proven locally, not deployed. Contract and as built:
`docs/visitor-widget/P2D.md` (§15: what differs). Migration
`461d_content_translations.sql` goes on WebYar by hand before the code. The plan
key `content_translation` is off everywhere until the Super Admin turns it on;
AI Translate also needs the plan's AI Assistant.

| Check (2026-12-26, final files, the pinned Chromium 153) | Result |
| --- | --- |
| The full stack in both editions: welcome and topic by hand, a card and an article with AI, review, publish, the visitor, an original that changes, the plan's key off and on | 10 passed; with the three other full-stack widget specs 65 passed |
| Six templates, both brands: switches in the page with everything open | `e2e/widgetContentLanguages.spec.ts`, 6 passed |
| The full language matrix | 10 passed, nothing cut off; print `c1e34d800089` |
| pg suites of the area | 335 passed (`aiKbTailMigrationCompatibility` on an empty database, as it wants) |

The review's ten findings were all real and are fixed, each with a test that
fails without the fix. Decided with them:
- An answer the AI was paid for never expires (it did after 30 days); only
  failed tries go.
- A topic or example that was edited takes its translations along as drafts to
  check, no longer published: the new label may be another topic.
- A field or option deleted from the call form takes its translations along;
  new ones get random ids.
- A save names the row it saw, not only its revision; 30 free estimates a
  minute per person.

| Check after the fixes (2026-12-26) | Result |
| --- | --- |
| Unit suites of the area (translation, widget, call widget, calls, help center, settings, CI rules) | 522 files, 8,656 passed |
| pg suites (461d, edit, read, billing, widgets, help center, database tools) | 15 files, 168 passed |
| `e2e/contentTranslationFullStack.spec.ts`, `e2e/widgetContentLanguages.spec.ts` | 10 and 6 passed |
| The language review and the layout print | unchanged, `c1e34d800089`: the matrix above still holds |

No budget raised. New: the call widget's `runtime-i18n-content.js` (cap 1 KB),
only on pages of a workspace with published call texts.

Open for the owner: which plans get the key; whether an AI draft of legal or
price texts needs a second person before it is published (today one press).

## P2E: state

The AI reads and answers in every Published visitor language, and the reply
e-mail follows the visitor's; built and proven locally, not deployed. Contract
and as built: `docs/visitor-widget/P2E.md` (§16: what differs, limits).
Migration `461e_multilingual_ai_and_visitor_mail.sql` goes on WebYar by hand
before the code. Everything is off: the plan key `ai_multilingual_answers` (no
plan has it), the workspace's switch, the Super Admin's mail switch. Off, a
turn is today's to the byte (`multilingual/offGolden.test.ts`).

| Check (2026-12-26) | Result |
| --- | --- |
| Unit suites of the area (AI, widget, edition, perf, i18n, plans, routing, security, architecture, commerce, AI billing, channels, CI, layout, inbox, translation, email, notifications, admin, `server/lib`), after the review | 1,181 files, 18,238 passed; skipped: the live OpenCart file (17) and 2 tests |
| pg suites of the area on a fresh database | before the review 23 files, 274 passed; after it the 15 the phase touches, 191 passed |
| `e2e/multilingualAnswersFullStack.spec.ts`, both editions, six templates, German and Arabic, after the review | 10 passed |
| The other full-stack specs that share its harness (translation, content, languages), before the review | 36 passed |
| Final run on the still tree: typecheck, complete unit suite | clean; 30,323 passed, 0 failed, 2,274 not run (they need a database or a browser stack) |
| Final run: 15 pg files on a fresh database, then the four full-stack specs (answers, content, translation, languages) | 195 passed; 46 passed |
| Widget files, and the layout print | unchanged; `c1e34d800089`, so the matrix of P2D holds |

Estimated cost of the reading: about 350 input and 90 output tokens a message,
about 0.00008 USD with the default model, only for a message the rules cannot
read (or knowledge in another language).

Review: 16 findings, all real, all fixed with a test each. The fact check
compares whole links, codes and numbers and holds dates, times and sizes; a
person is reached in more wordings and never promised when nobody was called,
in all twenty languages; a visitor may ask for another answer language, which
then holds for the conversation; no reading is paid for a message that is no
longer the last one or a plain request for a person; a translation published
for Persian, English or Turkish is said too, also with this feature off.

Open for the owner: which plans get the key; a trial with the real model on a
test workspace first (every model answer here was a stand-in); when the mail
switch goes on and who reads the 17 machine-written mails before that; whether
the fact check should later cover answers in English, Persian and Turkish while
the feature is off (today it does not).

## P3A: state

Own fields before a chat, in the leave-a-message form and in a form sent from
the Inbox; built and proven locally, not deployed. Contract and as built:
`docs/visitor-widget/P3A.md` (§9: what differs, limits, what P3B takes).
Migration `462_widget_forms.sql` goes on WebYar by hand before the code.
Everything is off: no plan has `advanced_forms`.

The consent question built beside it was taken out whole the same day, on the
owner's word (`OWNER_DECISIONS.md`, 12): module, route, settings, words, tables
and tests. A form keeps its "agreement" field; the sentence, its language and
its link stay in the submission. Of the changes to the existing consent setting
only this is kept: Smart Engagement's figures, the AI nudges and the live
presence send the page's answer and the server holds them to it (P3A.md §4.8).

| Check (2026-12-26, after the question was taken out) | Result |
| --- | --- |
| Typechecks, eslint on every touched and new file | clean |
| Unit suites (widget, panel, privacy, edition, i18n, architecture, security, perf, contentTranslation, plans, database, ci, inbox, contacts) | 658 files, 9,543 passed (three of them, on the language review, after the matrix below was measured again) |
| pg suites: 462, the forms' routes, 331, privacy export and erasure, visitor privacy | 6 files, 86 passed |
| pg suites of the widget, visitors, routing and content | 287 passed |
| `e2e/formsFullStack.spec.ts`, both editions, six templates | 8 passed; 2.7 min |
| Full language matrix, chat and call, twenty languages | 10 passed, no word cut off; `shared/visitorLanguageReview.json` updated |

Checked again the same day, after the second review (12 findings on the plan
switches and the forms, all real, all fixed with a test that fails without the
fix; PLAN_SWITCHES.md §3, P3A.md §4.3 to §4.6):

| Check | Result |
| --- | --- |
| Typechecks, eslint on every touched file | clean (2 warnings that were there) |
| Unit suites: plans, translation, panel, widget, inbox, admin, i18n, contentTranslation, architecture, conversations, ci, privacy | 616 files, 8,552 passed |
| pg suites: forms, sending and storing translations, content translation, widget | 25 files, 242 passed |
| The six full-stack specs, both editions, one worker | 62 passed, none skipped. Two runs before it failed on races of the specs themselves (a bubble redrawn while it was scrolled to; a panel request still under way when its browser closed); both are handled in the specs now |
| Full language matrix (one word less, `prefTitle`) | 10 passed, no word cut off; the review file updated |

Complete runs before the commit (2026-12-26, a still tree):

| Check | Result |
| --- | --- |
| Typecheck; the complete unit suite | clean; 30,573 passed, 0 failed, no unhandled error; 2,312 not run (they need a database) |
| 77 pg files on a real PostgreSQL 16 | 939 passed |
| All `e2e/*FullStack*` specs, both editions | 62 passed |
| Hermetic widget and call specs | 244 passed, 44 not run; the seven chat ones again after the last fix (a guard for a browser without `matchMedia`, P3A-9): 125 passed, 29 not run |
| Full language matrix | 10 passed, no word cut off |

Review of the first build: 18 findings (two of them the same), all real, all
fixed with a test each. What concerns forms: an id of a submission or of a
change stands for one answer: other words under it are refused, never "sent". A
form that asks something else at the same revision is shown again. Nothing is
taken while the chat, the widget or the plan's chat is off. Another customer of
the store does not inherit a form's draft. The workspace's fields alone are a
pre-chat form. Only a form in a chat can be changed later. More wordings of
passwords, cards and ID numbers are refused.

Sizes (gzip, WebYar / budget): loader 19,885 / 24,000; ext 7,489 / 8,000; late
10,581 / 12,000; form 4,804 / 7,000 and its sheet 1,161 / 2,000; first open of
`default` 31,330, `t1` 36,567, `t2` 37,646 / 40,000. No budget was raised; `t2`'s
renderer keeps 81 B.

| # | Decision | Why |
| --- | --- | --- |
| P3A-1 | A title, an introduction or a help text that names a password, a card or an ID number is warned about, not refused | "Never write your card number here" is good advice |
| P3A-2 | Withdrawn with D22 (a no given to the widget's own question) | the question is gone |
| P3A-3 | A visitor corrects a lost answer with a submission of its own; both are kept | neither is thrown away, and none is called sent that is not |
| P3A-4 | The field type is `agreement`, not `consent` | it is one field of a form, with no record of its own |
| P3A-5 | An agreement is stored only when the widget names the exact sentence it showed; otherwise the form is shown again (409) | publishing a translation does not raise the revision, so a sentence nobody read could be stored |
| P3A-6 | A tick is dropped with its sentence, a switch of language included | a yes is to the words that were read |
| P3A-7 | A plan that cannot be read is a 503 for forms and translations, and opens none of the twelve switches | it is an outage: neither "not found" nor "upgrade", and nothing sold by plan is given away |
| P3A-8 | What is stored may be sent back or shortened without the plan's switch; what is new or changed is refused | a page saves whole lists, and an owner must be able to take one card off |
| P3A-9 | On a touch screen Core marks the line tapped (`.is-on`, runtime-ext.js) and t1/t2 show its reply and copy by that, not by hover alone | the browsers of our tests (Chromium 153 and 159, touch emulated) leave nothing hovered after a tap, so the actions never showed; the test failed on the base commit `1608381a` too |

For the owner: apply 462, choose the plans that get `advanced_forms`, have the
17 machine-made language packs' new words read, decide the retention row
(seeded disabled: nothing is deleted by age until it is turned on).

### P3B: guided flows

Step-by-step paths a workspace writes (choices, cards, departments, forms, the AI, a person), started from a topic, a home
card or a smart action; built and proven locally, not deployed. Contract and as built: `docs/visitor-widget/P3B.md` (§12:
what differs; decisions P3B-1 to 9). Migration `462b_widget_flows.sql` goes on WebYar by hand before the code. Everything is
off: the thirteenth plan switch, `visitor_flows`, is on no plan, and no flow starts by itself.

| Check (2026-12-26, all lanes together) | Result |
| --- | --- |
| Both typechecks, eslint on every touched and new file | clean |
| Unit suites of the area (widget, panel, call widget, edition, perf, i18n, plans, routing, security, architecture, storage, privacy, database, ci, inbox, contacts, contentTranslation, layout, `server/lib`) | 808 files, 11,883 passed; the 3 tests of the language review were red until the matrix below was recorded |
| 35 pg files on a fresh database | 378 passed |
| `e2e/flowsFullStack.spec.ts`, both editions, six templates, and `planSwitchesFullStack` | 26 passed, none skipped |
| The other five full-stack specs | 54 passed |
| Full language matrix, chat and call, twenty languages, five widths | 10 passed, no word cut off; `shared/visitorLanguageReview.json` updated |

After the review (13 findings, all fixed; what changed: `docs/visitor-widget/P3B.md` §12), run again the same day: both
typechecks clean, eslint without errors; 11,575 unit tests of the area and 5,211 of the AI, conversation, edition, perf and
realtime suites (2 skipped); 57 pg files, 763 passed; `flowsFullStack` and `planSwitchesFullStack` 26 passed, none skipped;
`widgetLanguages` 35 passed and the language review still current (no word, sheet or renderer changed).

Complete runs before the commit (2026-12-26/27, a still tree): typechecks clean; the whole unit suite 30,739 passed, 0 failed
(2,360 not run: they need a database); 79 pg files 920 passed; hermetic widget and call specs 244 passed, 44 not run; all
full-stack specs 80 passed. The first full-stack run had one failure, a file picker never reported to a test: Playwright misses
one opened while it turns its interception on (6 of 60 presses on a bare page). The two specs keep a listener now, the form one
with a single press instead of retries; the 80 and 16 widget pg files (162) ran again after it. No product code changed for it.

Sizes (gzip / budget): `runtime-flow.js` 2,202 / 7,000 and its sheet 833 / 2,000; ext 7,599 / 8,000; late 10,597 / 12,000; the
tightest first open, `t2-intl`, 39,483 / 40,000. No budget was raised, no renderer changed.

For the owner: apply 462b, choose the plans that get `visitor_flows`, have the new words of the 17 machine-made packs read,
decide the retention row of the runs (180 days, seeded disabled).

### P4: shopping inside the chat

Product cards, "Add to cart" in the store's own cart, and discount codes; built and proven locally, not deployed. Contract and
as built: `docs/visitor-widget/P4.md` (§11). Migration `463_widget_shop.sql` goes on WebYar by hand before the code. Everything
is off: `widget_product_cards`, `widget_cart` and `widget_coupons` are on no plan, the workspace's three switches are off, and the
cart also waits for the switch in the store plugin, whose versions with it (WooCommerce 1.3.0, OpenCart 1.2.0) are not signed or
published.

| Check (2026-12-27, all lanes together) | Result |
| --- | --- |
| Both typechecks, eslint on every touched and new file | clean |
| Unit suites of the area (widget, edition, perf, i18n, plans, routing, security, architecture, commerce, plugins, AI, inbox, content translation, storage, privacy, database, ci, layout, billing, realtime, channels, `server/lib`) | green (about 1,210 files) |
| pg: 34 files before the review (400 of 401: `widgetFormsRoutes` failed once under load, then passed 7 of 7); after it the 19 that touch the shop, the AI engine or commerce | 315 passed |
| `e2e/shopFullStack.spec.ts`, both editions, six templates, and `planSwitchesFullStack` | 28 passed, none skipped |
| Real WooCommerce 9.4.0; real OpenCart 4.1.0.4, 4.1.0.0, 3.0.5.1: the cart, and the shipped widget in their pages | 95; 104, 103, 102; 2 browser tests on each shop |
| `e2e/widgetLanguages.spec.ts` | 35 passed before the review |
| The full language matrix, both widgets, recorded in `shared/visitorLanguageReview.json` | 10 passed, no word cut off |

After the last fix, on a still tree: both typechecks clean; the whole unit suite 31,021 passed, 0 failed, 2,400 not run (they want a
database); 88 pg files 1,020 passed; the hermetic browser specs of both widgets 244 passed, 44 not run; every full-stack spec 98 passed,
none skipped. Two faults of the specs themselves were fixed on the way: their ports are now below 32768 (an outgoing connection could hold
one), and the file-chooser listener is there from the page's start (the form spec then passed 8 of 8 runs). Red then, outside the
gate: `opencartLive.e2e` "a workspace with ONE store". The test was wrong, not the code (red at the base commit too); since the repairs
of 2026-12-27 it pins what is read and written and passes on the three real versions.

Sizes (gzip / budget): `runtime-shop.js` 5,515 / 9,000 and its sheet 1,176 / 2,000; ext 7,599 / 8,000; late 10,597 / 12,000. No budget
was raised, no renderer changed.

Decided in the review: a price a WooCommerce shop hides from visitors never leaves it, so a card of a plugin older than 1.3.0 (which cannot
tell) shows no price; `none` in the cart protocol is final; a code nobody gave is withheld from every answer of a workspace with coupons.

For the owner: apply 463, sign and publish the two plugins (P4.md §5.6), choose the plans, have the new words of the 17
machine-made packs read. A question: may WooCommerce cards stay without a price until 1.3.0 is published (as now), or should the product
cards be sold only after it?

### P5: visitor tickets

A visitor opens a ticket (subject, description, department, contact details, one file) from home, the chat, a guided flow or while the
team is away, and follows it under "My tickets". It is an ordinary conversation of the workspace's own Inbox with a subject and a
reference beside it. Built, integrated and reviewed locally, not deployed. Contract and as built: `docs/visitor-widget/P5.md` (§12).
Migration `464_visitor_tickets.sql` goes on WebYar by hand before the code. Everything is off: the seventeenth plan switch,
`widget_tickets`, is on no plan, and the workspace's own setting (`off`, `both`, `prefer`) is `off`.

| Check (2026-12-27, all lanes together) | Result |
| --- | --- |
| Both typechecks, eslint on every touched and new file | clean |
| Unit suites of the area (about 1,620 files) | green but for 3 tests of `visitorLanguageReview`, which wait for the review file to be made anew |
| pg: 39 files, the two of tickets among them | 510 passed |
| `e2e/ticketsFullStack.spec.ts`, both editions, six templates (3.5 to 4.5 minutes) | 22 passed, none skipped |
| `flows`, `forms`, `shop` and `planSwitchesFullStack` on the final widget | 54 passed, none skipped |
| The other full-stack specs of CI but `seoAudit` (not run: it needs port 443), before the last fix of the thread's scroll | 83 passed |
| The hermetic specs of the chat widget (`e2e/widget*.spec.ts`) | 338 passed, 43 not run (they want the full stack); one new test was put right after and passed 8 of 8 |

The review found seven faults (nine findings, two of them named twice), all real and put right, each with a test that fails without its fix
(P5.md §12). Run again after them:

| Check (2026-12-27, after the review) | Result |
| --- | --- |
| Both typechecks, eslint on every touched and new file | clean (2 fast-refresh warnings) |
| Unit suites: `src/test/widget`, and 18 other folders of the area | 5,896 (324 files) and 5,910 (467 files) passed, `visitorLanguageReview` with the new review file among them |
| pg: the two of tickets and 28 around conversations, outreach, forms, flows, routing, privacy | 470 passed |
| `tickets`, `flows`, `forms` and `planSwitchesFullStack` | 64 passed, none skipped |
| The language matrix and the review file made anew from it | 10 passed; `visitor-language-review.mjs --check` clean |
| `e2e/widgetChatScroll.spec.ts`, `e2e/widgetLanguages.spec.ts` | 41 passed |

Sizes (gzip / budget): `runtime-ticket.js` 3,684 / 7,000 and its sheet 1,115 / 2,000; `runtime-form.js` 4,928 / 7,000; the loader 19,951 / 24,000; ext
and late unchanged. First open of `default` 31,335, `t1` 36,574, `t2` 37,652, the tightest, `t2-intl`, 39,483, of 40,000. No budget was raised, no renderer changed.

Complete verification of the phase on a still tree (2026-12-27): both typechecks clean; the whole vitest suite 31,261
passed, none failed (2,461 need a database and were not run there); 24 PostgreSQL suites 317 passed; 250 hermetic browser
tests passed (44 need the full stack); full stack 124 passed, 1 failed, 1 did not run after it. The failure was the test's
own: `formsFullStack` read the away message as soon as its answers were kept, and the message is written after them. It
now waits for the message and checks at the end that no template has a second one; that spec then passed 8 of 8. The
complete suites run once more on the merged tree of P5 to P8.

| # | Decision | Why |
| --- | --- | --- |
| P5-1 | One open ticket per visitor; a second matter goes in the same thread, or waits until that one is closed | a visitor has one live conversation, and a second one would compete with it |
| P5-2 | A resolved ticket opens again by a reply; a closed one is final and offers a follow-up ticket | the rules of every conversation, unchanged |
| P5-3 | A ticket counts one conversation when it makes one, none when a chat becomes it; past the month's number it is taken as the leave-a-message form is | no new price, no double count |
| P5-4 | The reference opens nothing: whose ticket it is follows the visitor's signed identity only | a reference is read out, forwarded and guessed |
| P5-5 | The browser remembers only that there is a ticket (one flag), nothing of it | the way in is named right after a reload |
| P5-6 | A thread stays at its newest message when it loses room or the phone is turned; only the visitor's own scroll lets it go | a closed ticket's end and its rating were out of sight |
| P5-7 | A reply to a ticket the team has just closed is given back to its writer, in the follow-up form; it opens no other chat | it would have been out of the ticket and of its own context |
| P5-8 | Whatever a visitor sends beside a ticket that is being made (a message while the team is away, the message form after a lost answer) is in that ticket | one matter, one live conversation, one unit of the month |

For the owner: apply 464, choose the plans that get `widget_tickets`, have the new words of the 17 machine-made packs read. Questions: should a ticket
be spared the closing for quiet (today it closes like every chat after the workspace's 1 to 48 hours, never while the team owes an
answer); should a ticket sent while everybody is away mail the team as the leave-a-message form does (today it does not);
the switch "tickets" on the departments page is older and nothing reads it: use it or take it out; a price or a limit of its own for tickets
(today none).

### P5, P6 and P7 together (2026-12-27)

- One helper loads a lazy part with its stylesheet (`lazyPart`): P5 and P6 had each brought one of that name, and the later replaced the first.
- The tickets' items stand in the chat's menu, and bring that menu to a template without one. The calls have a row of their own in the chat, so
  they join a menu that is there and bring none.
- While the chat has a call in another tab of the visitor's, no call is offered here.
- A chat bar painted twice in one go gives the keyboard its place back.
- The panel's drawing of the menu has the tickets and the calls too.

### Plan switches (decision 13, 2026-12-26)

Twenty-six switches (`widget_call_actions` and `call_screen_share` are P7's, `visitor_flows` is P3B's, the three of the shop P4's, `widget_tickets` P5's, seven P6's, its two mail ones not shown while the platform sends visitors no mail) of the plan editor, seven of them new in P3A:
`widget_quick_topics`, `widget_booking_page`, `widget_help_search`,
`widget_reply_estimate`, `widget_queue_place`, `widget_visitor_languages`,
`visitor_mail_languages`. Before, these parts sat under `widget_appearance`,
`widget_reply_time_text` or no plan key. All off, on no plan, no migration. What
each does, what has none and why, and the rule for P4 to P8:
`docs/visitor-widget/PLAN_SWITCHES.md`.

### P8: repairs of P1 to P4 (2026-12-27)

Independent reads of P1 to P4 found faults that this work could repair itself; five lanes repaired them and one integration put them
together. What was wrong and which test holds each repair: `docs/visitor-widget/EVIDENCE.md` §3.9. One migration came with it,
`462c_qna_question_starts_a_flow.sql` (a column, no data; on WebYar by hand before the merge, after 462b). No plan key, budget or price was
added or raised, `/api/widget/config` with everything off is the text of before, and all of it stays off until its switch.

| Run (2026-12-27, the repaired tree) | Result |
| --- | --- |
| Three typechecks (app, server, node); eslint on every touched and new file | clean (3 warnings, none new in kind) |
| Unit suites of the touched areas, 1,299 files | 21,313 passed, 22 not run (17 want a real OpenCart); one was red over a scratch file of the run itself and passed once that was gone |
| 58 database files on a real PostgreSQL | 750 passed |
| The plugins' own suites | WooCommerce 248 tests, OpenCart 319 checks |
| Browser specs of both widgets, the API mocked | 480 passed, 58 not run (43 run in the full stack, 15 are the call screens' matrix, run on demand) |
| Every end-to-end spec of the area, both brands | 132 passed; the content spec again after its new check, 12 passed |
| Twenty languages at five widths, both widgets | 10 passed, no word cut off, nothing left in English |

A review of these repairs the same day found six more, all repaired: the comparison of a changed original read an article of unclosed
tags for minutes in a public read (now one pass, and over 200,000 characters it counts as changed); a Persian automation without a
translation went to visitors who read no Persian and kept the AI silent (now held back, the AI answers); links with Korean or Japanese
in them were cut; a changed short code and two swapped prices went unseen; five repairs had no test of their own; t1's English search
hint was missing from the owner's list (`ROLLOUT.md` §9). After them: three typechecks and eslint clean; 1,299 unit files, 21,340
passed, 22 not run; 58 database files, 751 passed; the plugins' suites as above; eight end-to-end specs on both brands, 102 passed and
one that read the database a moment before the message was written, whose check now waits for it.

Found by the integration's own pictures and
repaired: the Save button of the Q&A's edit form ran past its card on a 320 px phone. Left as they are: in t1 the header's second line is
cut with an ellipsis on a 320 px phone while the conversation menu stands beside it, and the phone inbox's empty box shows the first
words of its hint.

### P8: Core's parts, and main merged (2026-12-27)

- `origin/main` (`fa0beb5f`) is merged. Its migrations 448 and 449 are applied on both databases, so the ones of this work are now
  460 to 466 (13 files). Its rule for a WebYar workspace whose own language is English or Turkish holds beside the multilingual answers:
  what the visitor wrote decides, and that language answers when nothing else does.
- Each optional feature's side of Core left `runtime.js` for a file of its own, `runtime-part-<id>.js` (forms, flows, tickets, shop, controls,
  lang, home, calls), named by `/config` only while the option is on and brought by the loader with the first files. Core in Persian went
  from 68.0 KB before this work to 95.7 KB and is now 78.8 KB; the largest language is 80.9 KB. It has a limit for the first time,
  81.9 KB (`BUDGETS.chat.core`). How a part is written: `WIDGET_TEMPLATE_RULES.md` §2, "Core's parts".
- A part that does not come within 8 seconds is given up for that page view: the option falls back as its own module does, and nothing
  written is lost. A review of it found eight faults, all repaired, each with a test (`src/test/widget/runtimeParts.test.ts`).

### P8: the last review and the final run (2026-12-27)

Six read-only reviews of the joined tree (everything off, security, phases together, panel and documents, Core's calls part, the merge of
`main`), each finding checked by a second reader. What was confirmed is repaired in `bc172601` and named in its message; nothing that is
known is left open. The complete suites ran on the tree after it: `docs/visitor-widget/EVIDENCE.md` §8 has the figures, with the two
invitation tests that are red on `main` too. What waits for the owner: `docs/visitor-widget/ROLLOUT.md` §2.
