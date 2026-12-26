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
| P3 Flows, forms, consent | not started | | |
| P4 Storefront | not started | | |
| P5 Tickets | not started | | |
| P6 Menu, window, PDF, close | not started | | |
| P7 Calls, screen share | not started | | |
| P8 Integration, handoff | not started | | |

## Decisions on the audits of the owner's message (P2C, P2D, P2E)

P2C
- Drop `usual`: no built-in unmeasured promise at all, no column and no control for it. An owner who wants a promise writes custom text (kept as today). t2's help button follows availability too.
- Booking follows the audit; the callback step is P7.
- Languages: preview is panel-only; all 17 new packs stay `review:"machine"`; the panel says so. Production lists unchanged.
- Apply every pack correction of the packs audit (wrong meanings first), then rerun the packs check and the layout matrix.
- Apply the four QA patches, and with language-lists.patch the `.filter(isPanelLocale)` change in BrandingPage.tsx in the same commit. Fix the four small display defects of the call center language settings and set assignment_mode='manual' in the queue-place spec. Look at the wrapped Russian/Ukrainian badge at 320 px.
- Layout matrix: 320 and 768 px on every PR; full matrix on path changes, weekly, by hand.
P2D
- Outdated published text keeps being served with a mark for the owner; consent and flows fall back to the original.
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

Migration numbers: P1 448, P2 449 (languages) and 449b (translation), P2C 449c, P2D 449d, P2E 449e, P3 450, P4 451, P5 452, P6 453, P7 454.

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
migration `448_widget_first_impression.sql` goes before the code. Everything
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

Open questions for the owner: keep "Typically replies in a few minutes" where
nothing is measured; whether 20 conversations are enough for an estimate;
which plans get `widget_home_cards`; the booking page of each brand; the
topics t1 workspaces had saved now also show on their home; the owner's own long
reply-time line running under the close button in `default`/`intl`, as before.

## P2A: state

Twenty visitor languages for the chat and call widgets, built and proven
locally, not deployed. As built: `docs/visitor-widget/P2A.md`; migration
`449_widget_visitor_languages.sql` goes before the code. Off until the Super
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

Open questions for the owner: the 17 packs are written by machine and unread by
a native speaker (the panel says so): which languages to turn on before someone
reads them; a workspace's own welcome, topics and cards stay in the language
they were written in; the AI and e-mails keep the site's languages (a picked
one of those is followed); whether Turkish may take the wider layout too (a few
words are 2 to 7 px too long at 320 px today, `P2A.md` section 13).

## P2B: state

Two-way translation of website conversations between a visitor and an operator,
built and proven locally with a fake AI provider, not deployed. As built:
`docs/visitor-widget/P2B.md`; migration `449b_message_translation.sql` goes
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
migration `449c_widget_booking_language_preview.sql` goes before the code.

| Check (2026-12-26, final files, the pinned Chromium 153) | Result |
| --- | --- |
| Hermetic chat specs, `e2e/widget*.spec.ts` (the new `widgetHonestAnswers` in them) | 330 passed; the 43 full-stack ones skip there |
| Real server and database, both editions: `widgetFirstImpression`, `widgetLanguagesFullStack` | 29 + 14 passed |
| Call widget: behaviour, placement, languages | 121 passed |
| Both widgets in WebKitGTK (not Safari) | 16 passed |
| The full language matrix after the review's fixes | 10 passed, nothing cut off; print `bfcb5764efc6` |
| pg suites of the area (449, 449b, 449c, 448, 331, home cards, widget) | 215 passed (22 files) |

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
`449d_content_translations.sql` goes on WebYar by hand before the code. The plan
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
| pg suites (449d, edit, read, billing, widgets, help center, database tools) | 15 files, 168 passed |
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
Migration `449e_multilingual_ai_and_visitor_mail.sql` goes on WebYar by hand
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
